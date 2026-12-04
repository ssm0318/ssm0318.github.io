import { maskIgnoredLatexRanges } from "../latex-flattener/tex-scanner.mjs";
import { CHANGE_LIMITS, changeMarkerDiagnostic } from "./constants.mjs";

const WORD = /(?:[\p{L}\p{M}]\.)+[\p{L}\p{M}]|[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/uy;
const NUMBER = /\p{N}+(?:[.,]\p{N}+)*/uy;
const SENTENCE_PUNCTUATION = new Set([".", "!", "?", "…"]);
const HEADING_COMMANDS = new Set([
  "part",
  "chapter",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph",
  "title",
]);
const CAPTION_COMMANDS = new Set(["caption", "captionof"]);
const CITATION_COMMANDS = new Set([
  "autocite",
  "autocites",
  "avolcite",
  "avolcites",
  "cite",
  "citealp",
  "citealt",
  "citeauthor",
  "citefield",
  "citefullauthor",
  "citep",
  "cites",
  "citet",
  "citetitle",
  "citeyear",
  "citeyearnp",
  "citeyearpar",
  "fnotecite",
  "fnotecites",
  "fvolcite",
  "fvolcites",
  "footcite",
  "footcites",
  "fullcite",
  "nocite",
  "parencite",
  "parencites",
  "pnotecite",
  "pnotecites",
  "pvolcite",
  "pvolcites",
  "shortcite",
  "svolcite",
  "svolcites",
  "smartcite",
  "smartcites",
  "supercite",
  "textcite",
  "textcites",
  "tvolcite",
  "tvolcites",
  "volcite",
  "volcites",
]);
const HIDDEN_ARGUMENT_COMMANDS = new Set([
  "addbibresource",
  "bibliography",
  "bibliographystyle",
  "documentclass",
  "end",
  "FlatTeXOmittedAttachment",
  "include",
  "includegraphics",
  "includepdf",
  "includeonly",
  "input",
  "label",
  "lstinputlisting",
  "RequirePackage",
  "subfile",
  "url",
  "path",
  "usepackage",
]);
const MATH_ENVIRONMENTS = new Set([
  "align",
  "align*",
  "alignat",
  "alignat*",
  "displaymath",
  "equation",
  "equation*",
  "gather",
  "gather*",
  "math",
  "multline",
  "multline*",
]);
const REFERENCE_COMMANDS = new Set([
  "autoref",
  "cref",
  "Cref",
  "eqref",
  "nameref",
  "pageref",
  "ref",
  "vref",
]);
const COMMON_ABBREVIATION = /(?:\b(?:dr|mr|mrs|ms|prof|sr|jr|st|vs|etc|fig|eq|al)|\b(?:e\.g|i\.e))\.$/iu;

function buildEscapeMap(text) {
  const escaped = new Uint8Array(text.length);
  let backslashes = 0;
  for (let index = 0; index < text.length; index += 1) {
    escaped[index] = backslashes % 2;
    if (text[index] === "\\") backslashes += 1;
    else backslashes = 0;
  }
  return escaped;
}

function skipWhitespace(text, start, end = text.length) {
  let cursor = start;
  while (cursor < end && /\s/u.test(text[cursor])) cursor += 1;
  return cursor;
}

function readBalanced(text, escaped, start, open, close, limit = text.length) {
  if (text[start] !== open) return null;
  let depth = 1;
  let braceDepth = 0;
  for (let cursor = start + 1; cursor < limit; cursor += 1) {
    if (escaped[cursor]) continue;
    const character = text[cursor];
    if (open === "[" && character === "{") {
      braceDepth += 1;
      continue;
    }
    if (open === "[" && character === "}" && braceDepth > 0) {
      braceDepth -= 1;
      continue;
    }
    if (braceDepth > 0) continue;
    if (character === open) depth += 1;
    if (character === close) {
      depth -= 1;
      if (depth === 0) return { start, end: cursor + 1 };
    }
  }
  return null;
}

function readControl(text, start, limit = text.length) {
  if (text[start] !== "\\" || start + 1 >= limit) return null;
  let end = start + 1;
  while (end < limit && /[A-Za-z@]/u.test(text[end])) end += 1;
  if (end > start + 1) return { name: text.slice(start + 1, end), end, symbol: false };
  const width = text.codePointAt(start + 1) > 0xffff ? 2 : 1;
  return {
    name: text.slice(start + 1, start + 1 + width),
    end: start + 1 + width,
    symbol: true,
  };
}

function findEnvironmentCommand(
  masked,
  escaped,
  commandName,
  environment,
  start = 0,
  limit = masked.length,
) {
  const needle = `\\${commandName}`;
  let cursor = start;
  while (cursor < limit) {
    const found = masked.indexOf(needle, cursor);
    if (found === -1 || found >= limit) return null;
    const command = !escaped[found] && readControl(masked, found, limit);
    if (!command || command.name !== commandName) {
      cursor = found + 1;
      continue;
    }
    const group = commandArguments(masked, escaped, command.end, limit, 1).required[0];
    if (group && environmentName(masked, group) === environment) {
      return { start: found, end: group.end };
    }
    cursor = group?.end ?? command.end;
  }
  return null;
}

function documentBodyBounds(masked, escaped) {
  const begin = findEnvironmentCommand(masked, escaped, "begin", "document");
  if (!begin) return { start: 0, end: masked.length };
  const end = findEnvironmentCommand(masked, escaped, "end", "document", begin.end);
  return { start: begin.end, end: end?.start ?? masked.length };
}

function commandArguments(masked, escaped, commandEnd, limit, requiredLimit = Infinity) {
  let cursor = commandEnd;
  let argumentEnd = commandEnd;
  if (masked[cursor] === "*") cursor += 1;
  cursor = skipWhitespace(masked, cursor, limit);
  const optional = [];
  while (cursor < limit && masked[cursor] === "[") {
    const group = readBalanced(masked, escaped, cursor, "[", "]", limit);
    if (!group) return { optional, required: [], end: limit, malformed: true };
    optional.push(group);
    argumentEnd = group.end;
    cursor = skipWhitespace(masked, group.end, limit);
  }
  const required = [];
  while (
    required.length < requiredLimit &&
    cursor < limit &&
    masked[cursor] === "{"
  ) {
    const group = readBalanced(masked, escaped, cursor, "{", "}", limit);
    if (!group) {
      required.push({ start: cursor, end: limit, malformed: true });
      return { optional, required, end: limit, malformed: true };
    }
    required.push(group);
    argumentEnd = group.end;
    cursor = skipWhitespace(masked, group.end, limit);
  }
  return { optional, required, end: argumentEnd, malformed: false };
}

function visibleRequiredArgumentStart(
  masked,
  escaped,
  commandEnd,
  limit,
  requiredIndex = 0,
) {
  let cursor = commandEnd;
  if (masked[cursor] === "*") cursor += 1;

  for (let index = 0; index <= requiredIndex; index += 1) {
    cursor = skipWhitespace(masked, cursor, limit);
    while (masked[cursor] === "[") {
      const optional = readBalanced(masked, escaped, cursor, "[", "]", limit);
      if (!optional) return null;
      cursor = skipWhitespace(masked, optional.end, limit);
    }
    if (masked[cursor] !== "{") return null;
    if (index === requiredIndex) return cursor;
    const required = readBalanced(masked, escaped, cursor, "{", "}", limit);
    if (!required) return null;
    cursor = required.end;
  }

  return null;
}

function normalizeText(value) {
  return value.normalize("NFKC").toLocaleLowerCase("en-US");
}

function baseFlags(context = {}) {
  return Object.freeze({
    citation: Boolean(context.citation),
    reference: Boolean(context.reference),
    math: Boolean(context.math),
    heading: Boolean(context.heading),
    caption: Boolean(context.caption),
    number: Boolean(context.number),
  });
}

function mergeContext(parent, addition = {}) {
  return {
    heading: Boolean(parent?.heading || addition.heading),
    caption: Boolean(parent?.caption || addition.caption),
  };
}

function visibleText(atoms, start, end) {
  return atoms
    .slice(start, end)
    .map(({ raw }) => raw)
    .join(" ")
    .replace(/\s+([.,!?;:])/gu, "$1");
}

function hasParagraphBreak(masked, start, end) {
  return /(?:\r?\n)[\t ]*(?:\r?\n)/u.test(masked.slice(start, end));
}

function isAbbreviation(source, periodEnd, paragraphStart) {
  const prefix = source.slice(Math.max(paragraphStart, periodEnd - 20), periodEnd);
  if (COMMON_ABBREVIATION.test(prefix)) return true;
  const before = source.slice(Math.max(paragraphStart, periodEnd - 3), periodEnd);
  return /\b\p{L}\.$/u.test(before) && /\.\p{L}\.$/u.test(source.slice(periodEnd - 2, periodEnd + 2));
}

function segmentAtoms(source, masked, candidates) {
  if (candidates.length === 0) return { atoms: [], paragraphs: [], sentences: [] };

  const paragraphGroups = [];
  let paragraphStart = 0;
  for (let index = 1; index < candidates.length; index += 1) {
    if (hasParagraphBreak(masked, candidates[index - 1].end, candidates[index].start)) {
      paragraphGroups.push([paragraphStart, index]);
      paragraphStart = index;
    }
  }
  paragraphGroups.push([paragraphStart, candidates.length]);

  const sentenceDrafts = [];
  const paragraphDrafts = [];
  paragraphGroups.forEach(([atomStart, atomEnd], paragraphIndex) => {
    let sentenceStart = atomStart;
    const sentenceStartIndex = sentenceDrafts.length;
    for (let index = atomStart; index < atomEnd; index += 1) {
      const atom = candidates[index];
      const terminal =
        atom.type === "punctuation" && SENTENCE_PUNCTUATION.has(atom.normalized);
      const next = candidates[index + 1];
      const continuesTerminalRun =
        terminal &&
        next?.type === "punctuation" &&
        SENTENCE_PUNCTUATION.has(next.normalized) &&
        next.start === atom.end;
      if (
        !terminal ||
        continuesTerminalRun ||
        (atom.normalized === "." &&
          isAbbreviation(source, atom.end, candidates[atomStart].start))
      ) {
        continue;
      }
      sentenceDrafts.push({
        start: candidates[sentenceStart].start,
        end: atom.end,
        atomStart: sentenceStart,
        atomEnd: index + 1,
        paragraphIndex,
      });
      sentenceStart = index + 1;
    }
    if (sentenceStart < atomEnd) {
      sentenceDrafts.push({
        start: candidates[sentenceStart].start,
        end: candidates[atomEnd - 1].end,
        atomStart: sentenceStart,
        atomEnd,
        paragraphIndex,
      });
    }
    paragraphDrafts.push({
      start: candidates[atomStart].start,
      end: candidates[atomEnd - 1].end,
      atomStart,
      atomEnd,
      sentenceStart: sentenceStartIndex,
      sentenceEnd: sentenceDrafts.length,
      paragraphIndex,
    });
  });

  sentenceDrafts.forEach((sentence, sentenceIndex) => {
    for (let index = sentence.atomStart; index < sentence.atomEnd; index += 1) {
      candidates[index].sentenceIndex = sentenceIndex;
      candidates[index].paragraphIndex = sentence.paragraphIndex;
    }
  });

  const atoms = candidates.map((atom) => Object.freeze(atom));
  const sentences = sentenceDrafts.map((sentence) =>
    Object.freeze({
      ...sentence,
      visibleText: visibleText(atoms, sentence.atomStart, sentence.atomEnd),
    }),
  );
  const paragraphs = paragraphDrafts.map((paragraph) =>
    Object.freeze({
      ...paragraph,
      visibleText: visibleText(atoms, paragraph.atomStart, paragraph.atomEnd),
    }),
  );
  return { atoms, paragraphs, sentences };
}

function findMathEnd(masked, escaped, start, delimiter, limit) {
  for (let cursor = start + delimiter.length; cursor < limit; cursor += 1) {
    if (escaped[cursor]) continue;
    if (masked.startsWith(delimiter, cursor)) return cursor + delimiter.length;
  }
  return limit;
}

function findControlMathEnd(masked, escaped, start, closer, limit) {
  let cursor = start + 2;
  while (cursor < limit) {
    const found = masked.indexOf(closer, cursor);
    if (found === -1 || found >= limit) return limit;
    if (!escaped[found]) return found + closer.length;
    cursor = found + 1;
  }
  return limit;
}

function citationCommand(name) {
  return CITATION_COMMANDS.has(name.toLocaleLowerCase("en-US"));
}

function citationRequiredLimit(name) {
  if (name.endsWith("cites")) return Infinity;
  if (name === "citefield" || name.endsWith("volcite")) return 2;
  return 1;
}

function citationArguments(masked, escaped, commandEnd, limit, requiredLimit) {
  let cursor = commandEnd;
  let end = commandEnd;
  const required = [];
  if (masked[cursor] === "*") cursor += 1;

  while (cursor < limit) {
    cursor = skipWhitespace(masked, cursor, limit);
    while (masked[cursor] === "[" || masked[cursor] === "(") {
      const open = masked[cursor];
      const group = readBalanced(
        masked,
        escaped,
        cursor,
        open,
        open === "[" ? "]" : ")",
        limit,
      );
      if (!group) return { required, end: limit, malformed: true };
      end = group.end;
      cursor = skipWhitespace(masked, group.end, limit);
    }
    if (masked[cursor] !== "{") break;
    const group = readBalanced(masked, escaped, cursor, "{", "}", limit);
    if (!group) return { required, end: limit, malformed: true };
    required.push(group);
    end = group.end;
    cursor = group.end;
    if (required.length >= requiredLimit) break;
  }

  return { required, end, malformed: false };
}

function pushAtom(state, atom) {
  if (state.candidates.length >= CHANGE_LIMITS.visibleAtoms) {
    throw changeMarkerDiagnostic(
      "comparison_atom_limit",
      `The document contains more than ${CHANGE_LIMITS.visibleAtoms.toLocaleString("en-US")} visible comparison items.`,
    );
  }
  state.candidates.push(atom);
}

function addAtom(state, type, start, end, normalized, context, extraFlags = {}) {
  if (end <= start) return;
  pushAtom(state, {
    type,
    raw: state.source.slice(start, end),
    normalized,
    start,
    end,
    paragraphIndex: -1,
    sentenceIndex: -1,
    flags: baseFlags({ ...context, ...extraFlags }),
  });
}

function environmentName(source, group) {
  return source.slice(group.start + 1, group.end - 1).trim();
}

function mathEnvironmentEnd(masked, escaped, start, name, limit) {
  const closer = findEnvironmentCommand(masked, escaped, "end", name, start, limit);
  return closer?.end ?? limit;
}

export function atomizeLatex(source) {
  if (typeof source !== "string") throw new TypeError("LaTeX source must be a string");
  const masked = maskIgnoredLatexRanges(source);
  const escaped = buildEscapeMap(masked);
  const bounds = documentBodyBounds(masked, escaped);
  const state = { source, masked, candidates: [] };
  const groupContexts = [];
  const pendingContext = new Map();
  let cursor = bounds.start;

  while (cursor < bounds.end) {
    const inherited = groupContexts.at(-1) ?? {};
    const character = masked[cursor];

    if (/\s/u.test(character)) {
      cursor += 1;
      continue;
    }

    if (character === "{") {
      groupContexts.push(mergeContext(inherited, pendingContext.get(cursor)));
      pendingContext.delete(cursor);
      cursor += 1;
      continue;
    }
    if (character === "}") {
      groupContexts.pop();
      cursor += 1;
      continue;
    }

    if (character === "$" && !escaped[cursor]) {
      const delimiter = masked[cursor + 1] === "$" ? "$$" : "$";
      const end = findMathEnd(masked, escaped, cursor, delimiter, bounds.end);
      addAtom(state, "math", cursor, end, normalizeText(source.slice(cursor, end)), inherited, {
        math: true,
      });
      cursor = end;
      continue;
    }

    if (character === "\\") {
      const command = readControl(masked, cursor, bounds.end);
      if (!command) {
        cursor += 1;
        continue;
      }

      if (command.symbol) {
        if (command.name === "[" || command.name === "(") {
          const closer = command.name === "[" ? "\\]" : "\\)";
          const end = findControlMathEnd(masked, escaped, cursor, closer, bounds.end);
          addAtom(state, "math", cursor, end, normalizeText(source.slice(cursor, end)), inherited, {
            math: true,
          });
          cursor = end;
          continue;
        }
        const visibleSymbols = new Set(["%", "&", "#", "_", "{", "}", "$", "~"]);
        if (visibleSymbols.has(command.name)) {
          addAtom(state, "punctuation", cursor, command.end, command.name, inherited);
        }
        cursor = command.end;
        continue;
      }

      if (citationCommand(command.name)) {
        const lowerName = command.name.toLocaleLowerCase("en-US");
        const args = citationArguments(
          masked,
          escaped,
          command.end,
          bounds.end,
          citationRequiredLimit(lowerName),
        );
        const end = args.malformed || args.required.length > 0 ? args.end : command.end;
        addAtom(state, "citation", cursor, end, normalizeText(source.slice(cursor, end)), inherited, {
          citation: true,
        });
        cursor = end;
        continue;
      }
      if (REFERENCE_COMMANDS.has(command.name)) {
        const args = commandArguments(masked, escaped, command.end, bounds.end, 1);
        const end = args.required.length > 0 ? args.end : command.end;
        addAtom(state, "reference", cursor, end, normalizeText(source.slice(cursor, end)), inherited, {
          citation: true,
          reference: true,
        });
        cursor = end;
        continue;
      }
      if (HEADING_COMMANDS.has(command.name) || CAPTION_COMMANDS.has(command.name)) {
        const required = visibleRequiredArgumentStart(
          masked,
          escaped,
          command.end,
          bounds.end,
          command.name === "captionof" ? 1 : 0,
        );
        if (required !== null) {
          pendingContext.set(required, {
            heading: HEADING_COMMANDS.has(command.name),
            caption: CAPTION_COMMANDS.has(command.name),
          });
          cursor = required;
        } else {
          cursor = command.end;
        }
        continue;
      }
      if (command.name === "begin") {
        const required = commandArguments(masked, escaped, command.end, bounds.end, 1).required[0];
        if (required) {
          const name = environmentName(source, required);
          if (MATH_ENVIRONMENTS.has(name)) {
            const end = mathEnvironmentEnd(masked, escaped, required.end, name, bounds.end);
            addAtom(state, "math", cursor, end, normalizeText(source.slice(cursor, end)), inherited, {
              math: true,
            });
            cursor = end;
          } else {
            cursor = required.end;
          }
        } else {
          cursor = command.end;
        }
        continue;
      }
      if (HIDDEN_ARGUMENT_COMMANDS.has(command.name)) {
        const args = commandArguments(masked, escaped, command.end, bounds.end, 1);
        cursor = args.required.length > 0 || args.optional.length > 0 ? args.end : command.end;
        continue;
      }

      cursor = command.end;
      continue;
    }

    WORD.lastIndex = cursor;
    const word = WORD.exec(masked);
    if (word && word.index === cursor && WORD.lastIndex <= bounds.end) {
      addAtom(state, "word", cursor, WORD.lastIndex, normalizeText(word[0]), inherited);
      cursor = WORD.lastIndex;
      continue;
    }

    NUMBER.lastIndex = cursor;
    const number = NUMBER.exec(masked);
    if (number && number.index === cursor && NUMBER.lastIndex <= bounds.end) {
      addAtom(state, "number", cursor, NUMBER.lastIndex, normalizeText(number[0]), inherited, {
        number: true,
      });
      cursor = NUMBER.lastIndex;
      continue;
    }

    if (!/[\[\]]/u.test(character) && /[^\p{L}\p{M}\p{N}]/u.test(character)) {
      const width = source.codePointAt(cursor) > 0xffff ? 2 : 1;
      const end = Math.min(cursor + width, bounds.end);
      if (!/[~^]/u.test(character)) {
        addAtom(state, "punctuation", cursor, end, normalizeText(source.slice(cursor, end)), inherited);
      }
      cursor = end;
      continue;
    }

    cursor += source.codePointAt(cursor) > 0xffff ? 2 : 1;
  }

  return segmentAtoms(source, masked, state.candidates);
}
