import {
  CHANGE_LIMITS,
  changeMarkerDiagnostic,
} from "./constants.mjs";
import { atomizeLatex } from "./latex-atoms.mjs";
import { boundedMyers } from "./myers.mjs";

const FLAG_NAMES = Object.freeze([
  "citation",
  "reference",
  "math",
  "heading",
  "caption",
  "number",
]);

function normalizedVisibleText(item) {
  return item.visibleText
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/\s+/gu, " ")
    .trim();
}

function atomKey(atom) {
  return `${atom.type}\u0000${atom.normalized}`;
}

function createStageOptions(maxOperations) {
  let operations = 0;
  let pairOperations = 0;
  return Object.freeze({
    maxOperations,
    consumeOperation() {
      if (operations >= maxOperations) {
        throw changeMarkerDiagnostic(
          "comparison_operation_limit",
          `The comparison exceeded ${maxOperations.toLocaleString("en-US")} alignment operations in one stage.`,
        );
      }
      operations += 1;
    },
    reservePairOperations(count) {
      if (
        !Number.isSafeInteger(count) ||
        count < 0 ||
        pairOperations > maxOperations - count
      ) {
        throw changeMarkerDiagnostic(
          "comparison_operation_limit",
          `The comparison exceeded ${maxOperations.toLocaleString("en-US")} candidate-pair comparisons in one stage.`,
        );
      }
      pairOperations += count;
    },
  });
}

function alignmentProfile(item, key) {
  const tokens = key(item).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const counts = new Map();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return Object.freeze({ counts, length: tokens.length });
}

function alignmentSimilarity(left, right, operationOptions) {
  if (left.length === 0 || right.length === 0) return 0;
  const [smaller, larger] =
    left.counts.size <= right.counts.size
      ? [left.counts, right.counts]
      : [right.counts, left.counts];
  operationOptions.reservePairOperations(smaller.size);
  let common = 0;
  for (const [token, count] of smaller) {
    common += Math.min(count, larger.get(token) ?? 0);
  }
  return (2 * common) / (left.length + right.length);
}

function bestMonotoneSubset(smaller, larger, similarity) {
  const columns = larger.length + 1;
  const directions = new Uint8Array((smaller.length + 1) * columns);
  let previous = new Float64Array(columns);

  for (let smallerIndex = 1; smallerIndex <= smaller.length; smallerIndex += 1) {
    const current = new Float64Array(columns);
    current.fill(Number.NEGATIVE_INFINITY);
    for (let largerIndex = smallerIndex; largerIndex <= larger.length; largerIndex += 1) {
      const skipped = current[largerIndex - 1];
      const paired =
        previous[largerIndex - 1] +
        similarity(smallerIndex - 1, largerIndex - 1);
      if (paired >= skipped) {
        current[largerIndex] = paired;
        directions[smallerIndex * columns + largerIndex] = 1;
      } else {
        current[largerIndex] = skipped;
      }
    }
    previous = current;
  }

  const selected = new Int32Array(smaller.length);
  let largerIndex = larger.length;
  for (let smallerIndex = smaller.length; smallerIndex > 0; smallerIndex -= 1) {
    while (
      largerIndex >= smallerIndex &&
      directions[smallerIndex * columns + largerIndex] === 0
    ) {
      largerIndex -= 1;
    }
    selected[smallerIndex - 1] = largerIndex - 1;
    largerIndex -= 1;
  }
  return selected;
}

function pairEditBlock(deleted, inserted, key, operationOptions) {
  if (deleted.length === 0 || inserted.length === 0) return new Map();
  operationOptions.reservePairOperations(deleted.length * inserted.length);
  const deletedProfiles = deleted.map((item) => alignmentProfile(item, key));
  const insertedProfiles = inserted.map((item) => alignmentProfile(item, key));
  const matches = new Map();
  if (deleted.length <= inserted.length) {
    const selectedInserted = bestMonotoneSubset(
      deletedProfiles,
      insertedProfiles,
      (beforeIndex, afterIndex) =>
        alignmentSimilarity(
          deletedProfiles[beforeIndex],
          insertedProfiles[afterIndex],
          operationOptions,
        ),
    );
    for (let beforeIndex = 0; beforeIndex < selectedInserted.length; beforeIndex += 1) {
      matches.set(selectedInserted[beforeIndex], beforeIndex);
    }
    return matches;
  }

  const selectedDeleted = bestMonotoneSubset(
    insertedProfiles,
    deletedProfiles,
    (afterIndex, beforeIndex) =>
      alignmentSimilarity(
        deletedProfiles[beforeIndex],
        insertedProfiles[afterIndex],
        operationOptions,
      ),
  );
  for (let afterIndex = 0; afterIndex < selectedDeleted.length; afterIndex += 1) {
    matches.set(afterIndex, selectedDeleted[afterIndex]);
  }
  return matches;
}

function frozenRange(start, end) {
  return Object.freeze({ start, end });
}

function mergeFlags(...sources) {
  const flags = {};
  for (const name of FLAG_NAMES) {
    flags[name] = sources.some((source) => Boolean(source?.[name]));
  }
  return Object.freeze(flags);
}

function flagsForAtoms(atoms) {
  return mergeFlags(...atoms.map(({ flags }) => flags));
}

function sentenceAtoms(model, sentence) {
  return model.atoms.slice(sentence.atomStart, sentence.atomEnd);
}

function excerptAround(source, range) {
  const limit = CHANGE_LIMITS.excerptCodePoints;
  const selected = Array.from(source.slice(range.start, range.end));
  if (selected.length >= limit) return selected.slice(0, limit).join("");

  const remaining = limit - selected.length;
  const beforeBudget = Math.floor(remaining / 2);
  const before = Array.from(
    source.slice(Math.max(0, range.start - beforeBudget * 2), range.start),
  ).slice(-beforeBudget);
  const afterBudget = remaining - before.length;
  const after = Array.from(
    source.slice(range.end, Math.min(source.length, range.end + afterBudget * 2)),
  ).slice(0, afterBudget);
  return before.concat(selected, after).join("");
}

function changedOperation(operation, beforeAtoms, afterAtoms) {
  return (
    operation.type !== "equal" ||
    beforeAtoms[operation.beforeIndex]?.raw !== afterAtoms[operation.afterIndex]?.raw
  );
}

function collectAtomGroups(operations, beforeAtoms, afterAtoms) {
  const groups = [];
  let group = null;

  function ensureGroup() {
    group ??= {
      beforeIndices: [],
      afterIndices: [],
      rangeIndices: [],
    };
    return group;
  }

  function finishGroup() {
    if (group?.afterIndices.length > 0) groups.push(group);
    group = null;
  }

  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (changedOperation(operation, beforeAtoms, afterAtoms)) {
      const active = ensureGroup();
      if (operation.type !== "insert") {
        active.beforeIndices.push(operation.beforeIndex);
      }
      if (operation.type !== "delete") {
        active.afterIndices.push(operation.afterIndex);
        active.rangeIndices.push(operation.afterIndex);
      }
      continue;
    }

    if (!group) continue;
    let runEnd = index;
    while (
      runEnd < operations.length &&
      !changedOperation(operations[runEnd], beforeAtoms, afterAtoms)
    ) {
      runEnd += 1;
    }
    const separators = operations.slice(index, runEnd);
    const punctuationOnly = separators.every(
      (entry) => afterAtoms[entry.afterIndex]?.type === "punctuation",
    );
    if (runEnd < operations.length && punctuationOnly) {
      group.rangeIndices.push(...separators.map(({ afterIndex }) => afterIndex));
      index = runEnd - 1;
    } else {
      finishGroup();
      index = runEnd - 1;
    }
  }
  finishGroup();
  return groups;
}

function sentenceMetrics(operations, beforeAtoms, afterAtoms) {
  let commonWords = 0;
  for (const operation of operations) {
    if (
      operation.type === "equal" &&
      beforeAtoms[operation.beforeIndex]?.type === "word" &&
      afterAtoms[operation.afterIndex]?.type === "word"
    ) {
      commonWords += 1;
    }
  }
  const beforeWords = beforeAtoms.filter(({ type }) => type === "word").length;
  const afterWords = afterAtoms.filter(({ type }) => type === "word").length;
  const longerWordCount = Math.max(beforeWords, afterWords);
  return {
    longerWordCount,
    similarity: longerWordCount === 0 ? 1 : commonWords / longerWordCount,
  };
}

function makeAlignedDrafts(
  original,
  revised,
  originalSentence,
  revisedSentence,
  operationOptions,
) {
  const beforeAtoms = sentenceAtoms(original, originalSentence);
  const afterAtoms = sentenceAtoms(revised, revisedSentence);
  const operations = boundedMyers(beforeAtoms, afterAtoms, {
    key: atomKey,
    ...operationOptions,
  });
  const groups = collectAtomGroups(operations, beforeAtoms, afterAtoms);
  const metrics = sentenceMetrics(operations, beforeAtoms, afterAtoms);
  const sentenceRange = frozenRange(revisedSentence.start, revisedSentence.end);

  return groups.map((group) => {
    const changedBefore = group.beforeIndices.map((index) => beforeAtoms[index]);
    const changedAfter = group.afterIndices.map((index) => afterAtoms[index]);
    const rangeAtoms = group.rangeIndices.map((index) => afterAtoms[index]);
    const changedWordCount = Math.max(
      changedBefore.filter(({ type }) => type === "word").length,
      changedAfter.filter(({ type }) => type === "word").length,
    );
    const changedRatio =
      metrics.longerWordCount === 0
        ? 0
        : changedWordCount / metrics.longerWordCount;
    const flags = flagsForAtoms(changedBefore.concat(changedAfter));
    const minor =
      !flags.number &&
      !flags.citation &&
      !flags.math &&
      !flags.heading &&
      changedWordCount <= CHANGE_LIMITS.minorChangedWords &&
      changedRatio <= CHANGE_LIMITS.minorChangedRatio &&
      metrics.similarity >= CHANGE_LIMITS.minorSimilarity;
    const smallestRange = frozenRange(
      Math.min(...rangeAtoms.map(({ start }) => start)),
      Math.max(...rangeAtoms.map(({ end }) => end)),
    );

    return {
      autoCategory: minor ? "minor" : "substantial",
      phraseRange: minor ? smallestRange : sentenceRange,
      sentenceRange,
      flags,
    };
  });
}

function makeNewSentenceDraft(revised, sentence) {
  const range = frozenRange(sentence.start, sentence.end);
  return {
    autoCategory: "substantial",
    phraseRange: range,
    sentenceRange: range,
    flags: flagsForAtoms(sentenceAtoms(revised, sentence)),
  };
}

function effectiveRange(draft) {
  return draft.autoCategory === "substantial"
    ? draft.sentenceRange
    : draft.phraseRange;
}

function mergeDrafts(left, right) {
  const autoCategory =
    left.autoCategory === "substantial" || right.autoCategory === "substantial"
      ? "substantial"
      : "minor";
  const sentenceRange = frozenRange(
    Math.min(left.sentenceRange.start, right.sentenceRange.start),
    Math.max(left.sentenceRange.end, right.sentenceRange.end),
  );
  const combinedPhrase = frozenRange(
    Math.min(left.phraseRange.start, right.phraseRange.start),
    Math.max(left.phraseRange.end, right.phraseRange.end),
  );
  return {
    autoCategory,
    phraseRange: autoCategory === "substantial" ? sentenceRange : combinedPhrase,
    sentenceRange,
    flags: mergeFlags(left.flags, right.flags),
  };
}

function appendDraft(drafts, draft) {
  const previous = drafts.at(-1);
  if (previous) {
    const previousRange = effectiveRange(previous);
    const nextRange = effectiveRange(draft);
    if (
      nextRange.start < previousRange.end &&
      previousRange.start < nextRange.end
    ) {
      drafts[drafts.length - 1] = mergeDrafts(previous, draft);
      return;
    }
  }
  if (drafts.length >= CHANGE_LIMITS.reviewChanges) {
    throw changeMarkerDiagnostic(
      "comparison_change_limit",
      `The comparison contains more than ${CHANGE_LIMITS.reviewChanges.toLocaleString("en-US")} reviewable changes.`,
    );
  }
  drafts.push(draft);
}

function walkAlignment(before, after, key, onPair, onInsert, operationOptions) {
  const operations = boundedMyers(before, after, { key, ...operationOptions });
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (operation.type === "equal") {
      onPair(before[operation.beforeIndex], after[operation.afterIndex]);
      continue;
    }

    const deleted = [];
    const inserted = [];
    while (index < operations.length && operations[index].type !== "equal") {
      const edit = operations[index];
      if (edit.type === "delete") deleted.push(before[edit.beforeIndex]);
      else inserted.push(after[edit.afterIndex]);
      index += 1;
    }
    index -= 1;

    const matches = pairEditBlock(deleted, inserted, key, operationOptions);
    for (let insertion = 0; insertion < inserted.length; insertion += 1) {
      const deletion = matches.get(insertion);
      if (deletion === undefined) onInsert(inserted[insertion]);
      else onPair(deleted[deletion], inserted[insertion]);
    }
  }
}

function compareSentences(
  original,
  revised,
  originalParagraph,
  revisedParagraph,
  drafts,
  stages,
) {
  const before = original.sentences.slice(
    originalParagraph.sentenceStart,
    originalParagraph.sentenceEnd,
  );
  const after = revised.sentences.slice(
    revisedParagraph.sentenceStart,
    revisedParagraph.sentenceEnd,
  );
  walkAlignment(
    before,
    after,
    normalizedVisibleText,
    (originalSentence, revisedSentence) => {
      for (const draft of makeAlignedDrafts(
        original,
        revised,
        originalSentence,
        revisedSentence,
        stages.atoms,
      )) {
        appendDraft(drafts, draft);
      }
    },
    (sentence) => appendDraft(drafts, makeNewSentenceDraft(revised, sentence)),
    stages.sentences,
  );
}

function compareParagraphs(original, revised, drafts, stages) {
  walkAlignment(
    original.paragraphs,
    revised.paragraphs,
    normalizedVisibleText,
    (originalParagraph, revisedParagraph) =>
      compareSentences(
        original,
        revised,
        originalParagraph,
        revisedParagraph,
        drafts,
        stages,
      ),
    (paragraph) => {
      for (
        let index = paragraph.sentenceStart;
        index < paragraph.sentenceEnd;
        index += 1
      ) {
        appendDraft(drafts, makeNewSentenceDraft(revised, revised.sentences[index]));
      }
    },
    stages.paragraphs,
  );
}

function finalizeChanges(revisedTex, drafts) {
  return Object.freeze(
    drafts.map((draft, index) => {
      const excerptRange = effectiveRange(draft);
      return Object.freeze({
        id: `change-${String(index + 1).padStart(4, "0")}`,
        autoCategory: draft.autoCategory,
        category: draft.autoCategory,
        phraseRange: draft.phraseRange,
        sentenceRange: draft.sentenceRange,
        excerpt: excerptAround(revisedTex, excerptRange),
        flags: draft.flags,
      });
    }),
  );
}

export function compareLatexDocuments(
  originalTex,
  revisedTex,
  { maxOperations = CHANGE_LIMITS.myersOperations } = {},
) {
  if (typeof originalTex !== "string" || typeof revisedTex !== "string") {
    throw new TypeError("Both LaTeX documents must be strings");
  }
  if (!Number.isSafeInteger(maxOperations) || maxOperations < 0) {
    throw new RangeError("Comparison maxOperations must be a non-negative safe integer");
  }
  const original = atomizeLatex(originalTex);
  const revised = atomizeLatex(revisedTex);
  const drafts = [];
  const stages = Object.freeze({
    paragraphs: createStageOptions(maxOperations),
    sentences: createStageOptions(maxOperations),
    atoms: createStageOptions(maxOperations),
  });
  compareParagraphs(original, revised, drafts, stages);
  const changes = finalizeChanges(revisedTex, drafts);
  const stats = Object.freeze({
    total: changes.length,
    minor: changes.filter(({ autoCategory }) => autoCategory === "minor").length,
    substantial: changes.filter(
      ({ autoCategory }) => autoCategory === "substantial",
    ).length,
  });
  const warnings = Object.freeze([]);
  return Object.freeze({ changes, stats, warnings });
}
