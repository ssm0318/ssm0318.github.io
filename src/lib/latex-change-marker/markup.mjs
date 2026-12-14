import {
  findIgnoredLatexRanges,
  maskIgnoredLatexRanges,
  scanLatex,
} from "../latex-flattener/tex-scanner.mjs";
import {
  CHANGE_COLORS,
  CHANGE_LIMITS,
  changeMarkerDiagnostic,
} from "./constants.mjs";

const CATEGORIES = new Set(["minor", "substantial", "ignore"]);
const MARKER_NAME_OCCURRENCES =
  /ChangeMarker(?:HighlightsEnabled|Minor|Substantial)\d*/gu;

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

function structuralControlEnd(masked, escaped, commandEnd, name) {
  if (name !== "begin" && name !== "end") return commandEnd;
  let cursor = commandEnd;
  while (/\s/u.test(masked[cursor] ?? "")) cursor += 1;
  if (masked[cursor] !== "{") return commandEnd;
  let depth = 1;
  for (cursor += 1; cursor < masked.length; cursor += 1) {
    if (escaped[cursor]) continue;
    if (masked[cursor] === "{") depth += 1;
    else if (masked[cursor] === "}") {
      depth -= 1;
      if (depth === 0) return cursor + 1;
    }
  }
  return masked.length;
}

function controlSpans(masked, escaped) {
  const spans = [];
  for (let start = 0; start < masked.length; start += 1) {
    if (masked[start] !== "\\" || escaped[start]) continue;
    let end = start + 1;
    while (end < masked.length && /[A-Za-z@]/u.test(masked[end])) end += 1;
    let name;
    if (end > start + 1) {
      name = masked.slice(start + 1, end);
    } else if (end < masked.length) {
      const width = masked.codePointAt(end) > 0xffff ? 2 : 1;
      name = masked.slice(end, end + width);
      end += width;
    } else {
      name = "";
    }
    end = structuralControlEnd(masked, escaped, end, name);
    spans.push(Object.freeze({ start, end, name }));
    start = Math.max(start, end - 1);
  }
  return spans;
}

function lowerBoundSpans(spans, position) {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (spans[middle].start < position) low = middle + 1;
    else high = middle;
  }
  return low;
}

function splitsControl(spans, position) {
  const index = lowerBoundSpans(spans, position) - 1;
  const span = spans[index];
  return Boolean(span && span.start < position && position < span.end);
}

function crossesStructuralCommand(spans, start, end) {
  for (
    let index = lowerBoundSpans(spans, start);
    index < spans.length && spans[index].start < end;
    index += 1
  ) {
    if (["begin", "end", "par", "endgraf"].includes(spans[index].name)) {
      return true;
    }
  }
  return false;
}

function splitsSurrogate(text, position) {
  if (position <= 0 || position >= text.length) return false;
  const before = text.charCodeAt(position - 1);
  const after = text.charCodeAt(position);
  return (
    before >= 0xd800 &&
    before <= 0xdbff &&
    after >= 0xdc00 &&
    after <= 0xdfff
  );
}

function splitsDisplayDelimiter(masked, escaped, position) {
  return (
    position > 0 &&
    position < masked.length &&
    masked[position - 1] === "$" &&
    masked[position] === "$" &&
    !escaped[position - 1] &&
    !escaped[position]
  );
}

function intersectsIgnored(ranges, start, end) {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle].start < start) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && ranges[low - 1].end > start) return true;
  return Boolean(ranges[low] && ranges[low].start < end);
}

function pairedControlMathSpans(spans, sourceLength, opener, closer) {
  const ranges = [];
  let opening = null;
  for (const span of spans) {
    if (span.name === opener) {
      if (opening) ranges.push({ start: opening.start, end: span.start });
      opening = span;
    } else if (span.name === closer) {
      if (opening) {
        ranges.push({ start: opening.start, end: span.end });
        opening = null;
      } else {
        ranges.push({ start: 0, end: span.end });
      }
    }
  }
  if (opening) ranges.push({ start: opening.start, end: sourceLength });
  return ranges;
}

function mathRanges(masked, escaped, spans) {
  const ranges = [
    ...pairedControlMathSpans(spans, masked.length, "(", ")"),
    ...pairedControlMathSpans(spans, masked.length, "[", "]"),
  ];
  const openingByWidth = new Map();
  for (let index = 0; index < masked.length; index += 1) {
    if (masked[index] !== "$" || escaped[index]) continue;
    const width =
      masked[index + 1] === "$" && !escaped[index + 1] ? 2 : 1;
    const opening = openingByWidth.get(width);
    if (opening === undefined) openingByWidth.set(width, index);
    else {
      ranges.push({ start: opening, end: index + width });
      openingByWidth.delete(width);
    }
    index += width - 1;
  }
  for (const [width, start] of openingByWidth) {
    void width;
    ranges.push({ start, end: masked.length });
  }
  ranges.sort((left, right) => left.start - right.start || left.end - right.end);
  return Object.freeze(
    ranges.map(({ start, end }) => Object.freeze({ start, end })),
  );
}

function partiallyIntersectsMath(ranges, start, end) {
  for (const range of ranges) {
    if (range.start >= end) break;
    if (start >= range.end) continue;
    if (!(start <= range.start && end >= range.end)) return true;
  }
  return false;
}

function hasBalancedBraces(masked, escaped, start, end) {
  let depth = 0;
  for (let index = start; index < end; index += 1) {
    if (escaped[index]) continue;
    if (masked[index] === "{") depth += 1;
    else if (masked[index] === "}") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function crossesBlankLine(masked, start, end) {
  let sawLineBreak = false;
  for (let index = start; index < end; index += 1) {
    const character = masked[index];
    if (character === "\r" || character === "\n") {
      if (character === "\r" && masked[index + 1] === "\n") index += 1;
      if (sawLineBreak) return true;
      sawLineBreak = true;
      continue;
    }
    if (sawLineBreak && /[\t\f\v ]/u.test(character)) continue;
    sawLineBreak = false;
  }
  return false;
}

const ALIGNMENT_ROW_CONTROLS = new Set(["\\", "tabularnewline", "cr", "crcr"]);

function crossesAlignmentBoundary(masked, escaped, spans, start, end) {
  for (let index = start; index < end; index += 1) {
    if (masked[index] === "&" && !escaped[index]) return true;
  }
  for (
    let index = lowerBoundSpans(spans, start);
    index < spans.length && spans[index].start < end;
    index += 1
  ) {
    if (ALIGNMENT_ROW_CONTROLS.has(spans[index].name)) return true;
  }
  return false;
}

function validRangeShape(range, sourceLength) {
  return (
    range &&
    Number.isSafeInteger(range.start) &&
    Number.isSafeInteger(range.end) &&
    range.start >= 0 &&
    range.start < range.end &&
    range.end <= sourceLength
  );
}

function safeRange(context, range) {
  const {
    source,
    masked,
    escaped,
    spans,
    ignoredRanges,
    math,
    injectionIndex,
  } = context;
  if (!validRangeShape(range, source.length)) return false;
  if (
    splitsSurrogate(source, range.start) ||
    splitsSurrogate(source, range.end) ||
    splitsDisplayDelimiter(masked, escaped, range.start) ||
    splitsDisplayDelimiter(masked, escaped, range.end) ||
    splitsControl(spans, range.start) ||
    splitsControl(spans, range.end)
  ) {
    return false;
  }
  if (range.start < injectionIndex && injectionIndex < range.end) return false;
  if (intersectsIgnored(ignoredRanges, range.start, range.end)) return false;
  if (partiallyIntersectsMath(math, range.start, range.end)) return false;
  if (!hasBalancedBraces(masked, escaped, range.start, range.end)) return false;
  if (crossesBlankLine(masked, range.start, range.end)) return false;
  if (
    crossesAlignmentBoundary(masked, escaped, spans, range.start, range.end)
  ) {
    return false;
  }
  return !crossesStructuralCommand(spans, range.start, range.end);
}

function lineStarts(source) {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function lineAt(starts, position) {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle] <= position) low = middle + 1;
    else high = middle;
  }
  return Math.max(1, low);
}

function unsafeWarning(changeId, line) {
  return Object.freeze({
    code: "unsafe_change_range",
    changeId,
    line,
    message: `${changeId} was left unmarked near line ${line} because its LaTeX range was unsafe.`,
  });
}

function definedNames(masked, spans) {
  const names = new Set(spans.map(({ name }) => name));
  MARKER_NAME_OCCURRENCES.lastIndex = 0;
  for (const match of masked.matchAll(MARKER_NAME_OCCURRENCES)) names.add(match[0]);
  return names;
}

function collisionSafeNames(masked, spans) {
  const occupied = definedNames(masked, spans);
  let suffix = 1;
  while (true) {
    const ending = suffix === 1 ? "" : String(suffix);
    const names = Object.freeze({
      highlightToggle: `ChangeMarkerHighlightsEnabled${ending}`,
      minor: `ChangeMarkerMinor${ending}`,
      substantial: `ChangeMarkerSubstantial${ending}`,
    });
    if (
      !occupied.has(names.highlightToggle) &&
      !occupied.has(names.minor) &&
      !occupied.has(names.substantial)
    ) {
      return names;
    }
    suffix += 1;
  }
}

function macroControl(name) {
  return /^[A-Za-z@]+$/u.test(name)
    ? `\\${name}`
    : `\\csname ${name}\\endcsname`;
}

function macroDefinition(name, color) {
  const body = `#1{{\\color[HTML]{${color}}#1}}`;
  return /^[A-Za-z@]+$/u.test(name)
    ? `\\protected\\def\\${name}${body}`
    : `\\protected\\expandafter\\def\\csname ${name}\\endcsname${body}`;
}

function highlightToggleDefinition(name) {
  return /^[A-Za-z@]+$/u.test(name)
    ? `\\def\\${name}{}`
    : `\\expandafter\\def\\csname ${name}\\endcsname{}`;
}

function passThroughDefinition(name) {
  const body = "#1{#1}";
  return /^[A-Za-z@]+$/u.test(name)
    ? `\\long\\def\\${name}${body}`
    : `\\long\\expandafter\\def\\csname ${name}\\endcsname${body}`;
}

function definitions(names, colorMode) {
  const substantialColor =
    colorMode === "one" ? CHANGE_COLORS.minor : CHANGE_COLORS.substantial;
  return `\n% Change Marker highlighting\n${highlightToggleDefinition(
    names.highlightToggle,
  )} % Comment out this line for clean text.\n\\ifcsname ${
    names.highlightToggle
  }\\endcsname\n\\RequirePackage{xcolor}\n${macroDefinition(
    names.minor,
    CHANGE_COLORS.minor,
  )}\n${macroDefinition(
    names.substantial,
    substantialColor,
  )}\n\\else\n${passThroughDefinition(names.minor)}\n${passThroughDefinition(
    names.substantial,
  )}\n\\fi\n`;
}

function preambleInjectionIndex(mainTex) {
  const tokens = scanLatex(mainTex);
  const documentBegin = tokens.find(
    ({ name, required }) => name === "begin" && required[0]?.trim() === "document",
  );
  const documentClass = tokens.find(
    ({ name, end }) =>
      name === "documentclass" && (!documentBegin || end <= documentBegin.start),
  );
  return documentClass?.end ?? documentBegin?.start ?? 0;
}

export function insertMarkupPreamble(source, block) {
  if (!block) return source;
  const at = preambleInjectionIndex(source);
  return source.slice(0, at) + block + source.slice(at);
}

function coalesceCandidates(candidates) {
  const ordered = [...candidates].sort(
    (left, right) =>
      left.start - right.start ||
      left.end - right.end ||
      left.order - right.order,
  );
  const groups = [];
  for (const candidate of ordered) {
    const previous = groups.at(-1);
    if (previous && candidate.start < previous.end) {
      previous.end = Math.max(previous.end, candidate.end);
      if (candidate.category === "substantial") previous.category = "substantial";
      previous.members.push(candidate);
    } else {
      groups.push({
        start: candidate.start,
        end: candidate.end,
        category: candidate.category,
        members: [candidate],
      });
    }
  }
  return groups;
}

function wrapRanges(source, ranges, names) {
  const chunks = [];
  let cursor = 0;
  for (const range of ranges) {
    chunks.push(source.slice(cursor, range.start));
    chunks.push(`${macroControl(names[range.category])}{`);
    chunks.push(source.slice(range.start, range.end));
    chunks.push("}");
    cursor = range.end;
  }
  chunks.push(source.slice(cursor));
  return chunks.join("");
}

function validateOverrides(overrides, changeIds) {
  if (!(overrides instanceof Map)) {
    throw new TypeError("Change overrides must be a Map");
  }
  for (const [id, category] of overrides) {
    if (!changeIds.has(id) || !CATEGORIES.has(category)) {
      throw changeMarkerDiagnostic(
        "invalid_change_override",
        "A change override was invalid.",
      );
    }
  }
}

export function applyChangeMarkup({
  mainTex,
  changes,
  overrides = new Map(),
  colorMode = "two",
  includeEdits = false,
} = {}) {
  if (typeof mainTex !== "string" || !Array.isArray(changes)) {
    throw new TypeError("Markup requires mainTex and a change array");
  }
  if (colorMode !== "one" && colorMode !== "two") {
    throw changeMarkerDiagnostic("invalid_color_mode", "Color mode must be one or two.");
  }
  if (mainTex.length > CHANGE_LIMITS.markedMainTexCodeUnits) {
    throw changeMarkerDiagnostic(
      "marked_main_tex_limit",
      "The marked main.tex would exceed the processing limit.",
    );
  }

  const ids = new Set();
  for (const change of changes) {
    if (!change || typeof change.id !== "string" || ids.has(change.id)) {
      throw changeMarkerDiagnostic("invalid_change_model", "The change model was invalid.");
    }
    ids.add(change.id);
  }
  validateOverrides(overrides, ids);

  const sourceEscaped = buildEscapeMap(mainTex);
  const ignoredRanges = findIgnoredLatexRanges(mainTex, sourceEscaped);
  const masked = maskIgnoredLatexRanges(
    mainTex,
    sourceEscaped,
    ignoredRanges,
  );
  const escaped = buildEscapeMap(masked);
  const spans = controlSpans(masked, escaped);
  const math = mathRanges(masked, escaped, spans);
  const injectionIndex = preambleInjectionIndex(mainTex);
  const starts = lineStarts(mainTex);
  const names = collisionSafeNames(masked, spans);
  const context = {
    source: mainTex,
    masked,
    escaped,
    spans,
    ignoredRanges,
    math,
    injectionIndex,
  };
  const candidates = [];
  const warningRecords = [];
  const unsafeIds = new Set();
  let ignored = 0;

  for (const [order, change] of changes.entries()) {
    const category = overrides.has(change.id)
      ? overrides.get(change.id)
      : (change.category ?? change.autoCategory);
    if (!CATEGORIES.has(category)) {
      throw changeMarkerDiagnostic("invalid_change_model", "The change model was invalid.");
    }
    if (category === "ignore") {
      ignored += 1;
      continue;
    }
    const range = category === "substantial" ? change.sentenceRange : change.phraseRange;
    const candidate = {
      id: change.id,
      category,
      order,
      start: range?.start,
      end: range?.end,
    };
    if (!validRangeShape(range, mainTex.length)) {
      unsafeIds.add(change.id);
      warningRecords.push({
        order,
        warning: unsafeWarning(change.id, lineAt(starts, range?.start ?? 0)),
      });
      continue;
    }
    candidates.push(candidate);
  }

  const safeGroups = [];
  for (const group of coalesceCandidates(candidates)) {
    if (!safeRange(context, group)) {
      for (const member of group.members) {
        unsafeIds.add(member.id);
        warningRecords.push({
          order: member.order,
          warning: unsafeWarning(member.id, lineAt(starts, member.start)),
        });
      }
      continue;
    }
    safeGroups.push(group);
  }

  const safeIds = new Set(
    safeGroups.flatMap(({ members }) => members.map(({ id }) => id)),
  );
  let minor = 0;
  let substantial = 0;
  for (const candidate of candidates) {
    if (!safeIds.has(candidate.id)) continue;
    if (candidate.category === "minor") minor += 1;
    else substantial += 1;
  }
  const summary = Object.freeze({
    colorMode,
    ignored,
    macroNames: Object.freeze({
      minor: names.minor,
      substantial: names.substantial,
    }),
    marked: minor + substantial,
    minor,
    substantial,
    unsafeUnmarked: unsafeIds.size,
  });
  const warnings = Object.freeze(
    warningRecords
      .sort((left, right) => left.order - right.order)
      .map(({ warning }) => warning),
  );

  if (safeGroups.length === 0) {
    return Object.freeze({
      mainTex, warnings, summary,
      ...(includeEdits ? { editPlan: { definitionBlock: "", ranges: [] } } : {}),
    });
  }

  const definitionBlock = definitions(names, colorMode);
  let additions = definitionBlock.length;
  for (const group of safeGroups) {
    additions += macroControl(names[group.category]).length + 2;
  }
  const finalLength = mainTex.length + additions;
  if (
    !Number.isSafeInteger(finalLength) ||
    finalLength > CHANGE_LIMITS.markedMainTexCodeUnits
  ) {
    throw changeMarkerDiagnostic(
      "marked_main_tex_limit",
      "The marked main.tex would exceed the processing limit.",
    );
  }

  const withDefinitions = `${mainTex.slice(0, injectionIndex)}${definitionBlock}${mainTex.slice(injectionIndex)}`;
  const shiftedRanges = safeGroups.map((group) => {
    const shift = group.start >= injectionIndex ? definitionBlock.length : 0;
    return {
      category: group.category,
      start: group.start + shift,
      end: group.end + shift,
    };
  });
  const markedMainTex = wrapRanges(withDefinitions, shiftedRanges, names);
  if (markedMainTex.length !== finalLength) {
    throw changeMarkerDiagnostic("marked_main_tex_limit", "Marked source sizing failed.");
  }
  return Object.freeze({
    mainTex: markedMainTex, warnings, summary,
    ...(includeEdits ? { editPlan: {
      definitionBlock,
      ranges: safeGroups.map(({ start, end, category }) => ({
        start, end, prefix: macroControl(names[category]) + "{",
      })),
    } } : {}),
  });
}
