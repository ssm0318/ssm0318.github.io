import {
  LIMITS,
  diagnostic,
  ensureSourceEntryTextSize,
  ensureSourceTextSize,
} from "./constants.mjs";
import { mergeBibliographies } from "./bibliography.mjs";
import { normalizeArchivePath, resolveArchivePath } from "./paths.mjs";
import { maskIgnoredLatexRanges, scanLatex } from "./tex-scanner.mjs";
import { appendSourceSpan, rebaseSourceSpans } from "./source-spans.mjs";

const SOURCE_EXTENSIONS = [".tex", ".ltx"];
const MEDIA_EXTENSIONS = [".pdf", ".png", ".jpg", ".jpeg", ".eps", ".svg"];
const FONT_EXTENSIONS = [".otf", ".ttf", ".woff", ".woff2"];
const FONT_FACE_OPTION_KEYS = new Set([
  "boldfont",
  "bolditalicfont",
  "boldslantedfont",
  "italicfont",
  "slantedfont",
  "smallcapsfont",
  "uprightfont",
]);
const TEXT_SUPPORT_EXTENSIONS = new Set([
  ".bbx",
  ".bst",
  ".cbx",
  ".cfg",
  ".clo",
  ".cls",
  ".dbx",
  ".def",
  ".fd",
  ".lbx",
  ".sty",
]);
const FORBIDDEN_ATTACHMENT_EXTENSIONS = /\.(?:tex|ltx|bib)$/iu;
const ATTACHMENT_MARKER_NAMESPACE = "\uE000FLATTEX_ATTACHMENT_";
const ATTACHMENT_MARKER_SUFFIX = "\uE001";
const EXTRA_COMMANDS = new Map([
  ["end", { required: 1, kind: "structural", argument: 0 }],
  ["graphicspath", { required: 1, kind: "graphic-path", argument: 0 }],
  ["lstinputlisting", { required: 1, kind: "listing", argument: 0 }],
  ["verbatiminput", { required: 1, kind: "listing", argument: 0 }],
  ["VerbatimInput", { required: 1, kind: "listing", argument: 0 }],
  ["inputminted", { required: 2, kind: "listing", argument: 1 }],
  ["setmainfont", { required: 1, kind: "font", argument: 0 }],
  ["setsansfont", { required: 1, kind: "font", argument: 0 }],
  ["setmonofont", { required: 1, kind: "font", argument: 0 }],
  [
    "newfontface",
    { required: 1, kind: "font", argument: 0, leadingControlSequence: true },
  ],
  [
    "newfontfamily",
    { required: 1, kind: "font", argument: 0, leadingControlSequence: true },
  ],
  ["csvreader", { required: 1, kind: "data", argument: 0 }],
  ["csvautotabular", { required: 1, kind: "data", argument: 0 }],
  ["pgfplotstableread", { required: 1, kind: "data", argument: 0 }],
  ["DTLloaddb", { required: 2, kind: "data", argument: 1 }],
  [
    "RequireBibliographyStyle",
    { required: 1, kind: "bib-support", argument: 0, extensions: [".bbx"] },
  ],
  [
    "RequireCitationStyle",
    { required: 1, kind: "bib-support", argument: 0, extensions: [".cbx"] },
  ],
  [
    "DeclareDatamodel",
    { required: 1, kind: "bib-support", argument: 0, extensions: [".dbx"] },
  ],
  [
    "DeclareLanguageMapping",
    { required: 2, kind: "bib-support", argument: 1, extensions: [".lbx"] },
  ],
]);
const DEPENDENCY_REQUIRED_GROUPS = new Map([
  ["input", 1],
  ["include", 1],
  ["includeonly", 1],
  ["subfile", 1],
  ["import", 2],
  ["subimport", 2],
  ["bibliography", 1],
  ["addbibresource", 1],
  ["bibliographystyle", 1],
  ["includegraphics", 1],
  ["includepdf", 1],
  ["documentclass", 1],
  ["usepackage", 1],
  ["RequirePackage", 1],
  ["begin", 1],
  ...[...EXTRA_COMMANDS]
    .filter(([, spec]) => spec.kind !== "structural")
    .map(([name, spec]) => [name, spec.required]),
]);

const encoder = new TextEncoder();

function pathDirectory(path) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function pathBasename(path) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function pathExtension(path) {
  const basename = pathBasename(path);
  const dot = basename.lastIndexOf(".");
  return dot <= 0 ? "" : basename.slice(dot).toLowerCase();
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function withoutSourceExtension(path) {
  return path.replace(/\.(?:tex|ltx)$/iu, "");
}

function hasExplicitExtension(path) {
  return pathExtension(path) !== "";
}

function isStaticReference(value) {
  if (typeof value !== "string") return false;
  const reference = value.trim();
  return (
    reference !== "" &&
    !/[\\{}#$%^~\0]/u.test(reference) &&
    !/^[A-Za-z][A-Za-z\d+.-]*:/u.test(reference)
  );
}

function safePath(operation) {
  try {
    return operation();
  } catch {
    return null;
  }
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function resolveFromDirectory(reference, directory) {
  return resolveArchivePath(reference, directory ? `${directory}/` : "");
}

function referenceBases(reference, owner, importContext) {
  return unique([
    safePath(() => normalizeArchivePath(reference)),
    importContext
      ? safePath(() => resolveFromDirectory(reference, importContext))
      : null,
    safePath(() => resolveArchivePath(reference, owner)),
  ]);
}

function extensionCandidates(base, reference, extensions, allowAnyExplicit = false) {
  if (hasExplicitExtension(reference)) {
    return allowAnyExplicit || extensions.includes(pathExtension(reference)) ? [base] : [];
  }
  return extensions.map((extension) => `${base}${extension}`);
}

function resolveReference(
  archive,
  reference,
  owner,
  importContext,
  extensions,
  allowAnyExplicit = false,
) {
  for (const base of referenceBases(reference, owner, importContext)) {
    const candidates = extensionCandidates(
      base,
      reference,
      extensions,
      allowAnyExplicit,
    ).filter((path) => archive.entries.has(path));
    if (candidates.length) return { path: candidates[0], candidates };
  }
  return null;
}

function combineImportPath(baseDirectory, directory, file) {
  const importDirectory = baseDirectory
    ? resolveFromDirectory(directory, baseDirectory)
    : normalizeArchivePath(directory);
  return resolveFromDirectory(file, importDirectory);
}

function resolveImportReference(archive, token, owner, importContext) {
  const directory = token.required[0].trim();
  const file = token.required[1].trim();
  const ownerDirectory = pathDirectory(owner);
  const baseDirectories =
    token.name === "subimport"
      ? [importContext ?? ownerDirectory]
      : ["", importContext ?? ownerDirectory, ownerDirectory];

  for (const baseDirectory of new Set(baseDirectories)) {
    const base = safePath(() => combineImportPath(baseDirectory, directory, file));
    if (!base) continue;
    const candidates = extensionCandidates(
      base,
      file,
      SOURCE_EXTENSIONS,
      true,
    ).filter((path) => archive.entries.has(path));
    if (candidates.length) {
      return {
        candidates,
        importContext: pathDirectory(candidates[0]),
        path: candidates[0],
      };
    }
  }
  return null;
}

function buildEscapeMap(text) {
  const escaped = new Uint8Array(text.length);
  let backslashes = 0;
  for (let index = 0; index < text.length; index += 1) {
    escaped[index] = backslashes % 2;
    backslashes = text[index] === "\\" ? backslashes + 1 : 0;
  }
  return escaped;
}

function readControlWord(text, start, escaped = buildEscapeMap(text)) {
  if (text[start] !== "\\" || escaped[start]) return null;
  let end = start + 1;
  while (end < text.length && /[A-Za-z@]/u.test(text[end])) end += 1;
  return end === start + 1 ? null : { name: text.slice(start + 1, end), end };
}

function skipLine(text, start) {
  let end = start;
  while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end += 1;
  return end;
}

function skipWhitespace(text, start) {
  let cursor = start;
  while (/\s/u.test(text[cursor] ?? "")) cursor += 1;
  return cursor;
}

function skipWhitespaceAndComments(text, start, escaped) {
  let cursor = start;
  while (cursor < text.length) {
    while (/\s/u.test(text[cursor] ?? "")) cursor += 1;
    if (text[cursor] !== "%" || escaped[cursor]) break;
    cursor = skipLine(text, cursor + 1);
  }
  return cursor;
}

function semanticArgumentValue(source, escaped, start, end) {
  const segments = [];
  let segmentStart = start;
  let cursor = start;

  while (cursor < end) {
    if (source[cursor] !== "%" || escaped[cursor]) {
      cursor += 1;
      continue;
    }

    segments.push(source.slice(segmentStart, cursor));
    cursor = skipLine(source, cursor + 1);
    if (source[cursor] === "\r") cursor += 1;
    if (source[cursor] === "\n") cursor += 1;
    segmentStart = cursor;
  }

  segments.push(source.slice(segmentStart, end));
  return segments.join("");
}

function readBalancedGroup(
  masked,
  source,
  start,
  open,
  close,
  escaped = buildEscapeMap(masked),
  sourceEscaped = source === masked ? escaped : buildEscapeMap(source),
) {
  if (masked[start] !== open) return null;
  let delimiterDepth = 1;
  let braceDepth = 0;
  for (let cursor = start + 1; cursor < masked.length; cursor += 1) {
    if (escaped[cursor]) continue;
    const character = masked[cursor];
    if (open === "[" && character === "{") {
      braceDepth += 1;
      continue;
    }
    if (open === "[" && character === "}" && braceDepth > 0) {
      braceDepth -= 1;
      continue;
    }
    if (braceDepth > 0) continue;
    if (character === open) delimiterDepth += 1;
    if (character === close) {
      delimiterDepth -= 1;
      if (delimiterDepth === 0) {
        return {
          value: semanticArgumentValue(source, sourceEscaped, start + 1, cursor),
          end: cursor + 1,
        };
      }
    }
  }
  return null;
}

function scanAdditionalLatex(text) {
  const sourceEscaped = buildEscapeMap(text);
  const masked = maskIgnoredLatexRanges(text, sourceEscaped);
  const escaped = buildEscapeMap(masked);
  const tokens = [];
  let cursor = 0;
  while (cursor < masked.length) {
    const command = readControlWord(masked, cursor, escaped);
    const spec = command && EXTRA_COMMANDS.get(command.name);
    if (!command || !spec) {
      cursor += 1;
      continue;
    }
    let end = command.end;
    if (masked[end] === "*") end += 1;
    end = skipWhitespace(masked, end);
    let leadingControl = null;
    if (spec.leadingControlSequence) {
      const control = readControlWord(masked, end, escaped);
      if (!control) {
        cursor = command.end;
        continue;
      }
      leadingControl = text.slice(end, control.end);
      end = skipWhitespace(masked, control.end);
    }
    const optional = [];
    let unterminatedGroup = false;
    while (masked[end] === "[") {
      const group = readBalancedGroup(
        masked,
        text,
        end,
        "[",
        "]",
        escaped,
        sourceEscaped,
      );
      if (!group) {
        unterminatedGroup = true;
        break;
      }
      optional.push(group.value);
      end = skipWhitespace(masked, group.end);
    }
    const required = [];
    for (
      let index = 0;
      index < spec.required && !unterminatedGroup;
      index += 1
    ) {
      const group = readBalancedGroup(
        masked,
        text,
        end,
        "{",
        "}",
        escaped,
        sourceEscaped,
      );
      if (!group) {
        unterminatedGroup = masked[end] === "{";
        break;
      }
      required.push(group.value);
      end = group.end;
      if (index < spec.required - 1) end = skipWhitespace(masked, end);
    }
    if (required.length !== spec.required) {
      cursor = unterminatedGroup ? masked.length : command.end;
      continue;
    }
    tokens.push({
      name: command.name,
      start: cursor,
      end,
      required,
      optional,
      raw: text.slice(cursor, end),
      spec,
      leadingControl,
    });
    cursor = end;
  }
  return tokens;
}

function findMalformedDependency(text) {
  const sourceEscaped = buildEscapeMap(text);
  const masked = maskIgnoredLatexRanges(text, sourceEscaped);
  const escaped = buildEscapeMap(masked);
  let cursor = 0;
  while (cursor < masked.length) {
    const command = readControlWord(masked, cursor, escaped);
    const requiredCount = command && DEPENDENCY_REQUIRED_GROUPS.get(command.name);
    if (!command || requiredCount === undefined) {
      cursor += 1;
      continue;
    }

    let end = command.end;
    if (masked[end] === "*") end += 1;
    end = skipWhitespace(masked, end);
    const spec = EXTRA_COMMANDS.get(command.name);
    if (spec?.leadingControlSequence) {
      const control = readControlWord(masked, end, escaped);
      if (!control) {
        cursor = command.end;
        continue;
      }
      end = skipWhitespace(masked, control.end);
    }
    while (masked[end] === "[") {
      const optional = readBalancedGroup(
        masked,
        text,
        end,
        "[",
        "]",
        escaped,
        sourceEscaped,
      );
      if (!optional) {
        return { name: command.name, start: cursor };
      }
      end = skipWhitespace(masked, optional.end);
    }

    let malformed = false;
    let requiredRead = 0;
    for (let index = 0; index < requiredCount; index += 1) {
      if (masked[end] !== "{") {
        malformed = requiredRead > 0;
        break;
      }
      const group = readBalancedGroup(
        masked,
        text,
        end,
        "{",
        "}",
        escaped,
        sourceEscaped,
      );
      if (!group) {
        malformed = true;
        break;
      }
      requiredRead += 1;
      end = group.end;
      if (index < requiredCount - 1) end = skipWhitespace(masked, end);
    }
    if (malformed) {
      return { name: command.name, start: cursor };
    }
    cursor = Math.max(command.end, end);
  }
  return null;
}

function replaceRequiredArgument(
  raw,
  argumentIndex,
  replacement,
  { leadingControlSequence = false } = {},
) {
  const sourceEscaped = buildEscapeMap(raw);
  const masked = maskIgnoredLatexRanges(raw, sourceEscaped);
  const escaped = buildEscapeMap(masked);
  const command = readControlWord(masked, 0, escaped);
  if (!command) return raw;
  let cursor = command.end;
  if (masked[cursor] === "*") cursor += 1;
  cursor = skipWhitespace(masked, cursor);
  if (leadingControlSequence) {
    const control = readControlWord(masked, cursor, escaped);
    if (!control) return raw;
    cursor = skipWhitespace(masked, control.end);
  }
  while (masked[cursor] === "[") {
    const group = readBalancedGroup(
      masked,
      raw,
      cursor,
      "[",
      "]",
      escaped,
      sourceEscaped,
    );
    if (!group) return raw;
    cursor = skipWhitespace(masked, group.end);
  }
  for (let index = 0; index <= argumentIndex; index += 1) {
    const group = readBalancedGroup(
      masked,
      raw,
      cursor,
      "{",
      "}",
      escaped,
      sourceEscaped,
    );
    if (!group) return raw;
    if (index === argumentIndex) {
      return `${raw.slice(0, cursor + 1)}${replacement}${raw.slice(group.end - 1)}`;
    }
    cursor = skipWhitespace(masked, group.end);
  }
  return raw;
}

function replaceOptionalArgument(
  raw,
  optionalIndex,
  replacement,
  { leadingControlSequence = false } = {},
) {
  const sourceEscaped = buildEscapeMap(raw);
  const masked = maskIgnoredLatexRanges(raw, sourceEscaped);
  const escaped = buildEscapeMap(masked);
  const command = readControlWord(masked, 0, escaped);
  if (!command) return raw;
  let cursor = command.end;
  if (masked[cursor] === "*") cursor += 1;
  cursor = skipWhitespace(masked, cursor);
  if (leadingControlSequence) {
    const control = readControlWord(masked, cursor, escaped);
    if (!control) return raw;
    cursor = skipWhitespace(masked, control.end);
  }
  for (let index = 0; masked[cursor] === "["; index += 1) {
    const group = readBalancedGroup(
      masked,
      raw,
      cursor,
      "[",
      "]",
      escaped,
      sourceEscaped,
    );
    if (!group) return raw;
    if (index === optionalIndex) {
      const value = replacement === null ? "" : `[${replacement}]`;
      return `${raw.slice(0, cursor)}${value}${raw.slice(group.end)}`;
    }
    cursor = skipWhitespace(masked, group.end);
  }
  return raw;
}

function splitTopLevelOptions(value) {
  const escaped = buildEscapeMap(value);
  const segments = [];
  let braces = 0;
  let brackets = 0;
  let start = 0;
  for (let cursor = 0; cursor < value.length; cursor += 1) {
    if (escaped[cursor]) continue;
    if (value[cursor] === "{") braces += 1;
    else if (value[cursor] === "}" && braces > 0) braces -= 1;
    else if (value[cursor] === "[") brackets += 1;
    else if (value[cursor] === "]" && brackets > 0) brackets -= 1;
    else if (value[cursor] === "," && braces === 0 && brackets === 0) {
      segments.push(value.slice(start, cursor));
      start = cursor + 1;
    }
  }
  segments.push(value.slice(start));
  return segments;
}

function fontOption(segment) {
  const escaped = buildEscapeMap(segment);
  let braces = 0;
  let equals = -1;
  for (let cursor = 0; cursor < segment.length; cursor += 1) {
    if (escaped[cursor]) continue;
    if (segment[cursor] === "{") braces += 1;
    else if (segment[cursor] === "}" && braces > 0) braces -= 1;
    else if (segment[cursor] === "=" && braces === 0) {
      equals = cursor;
      break;
    }
  }
  if (equals === -1) return null;
  const key = segment.slice(0, equals).trim().toLowerCase();
  const rawValue = segment.slice(equals + 1);
  const leading = /^\s*/u.exec(rawValue)[0];
  const trailing = /\s*$/u.exec(rawValue)[0];
  const core = rawValue.slice(leading.length, rawValue.length - trailing.length);
  let value = core;
  let braced = false;
  if (core.startsWith("{")) {
    const group = readBalancedGroup(core, core, 0, "{", "}");
    if (group?.end === core.length) {
      value = group.value.trim();
      braced = true;
    }
  }
  return {
    key,
    value,
    withValue(replacement) {
      const formatted = braced ? `{${replacement}}` : replacement;
      return `${segment.slice(0, equals + 1)}${leading}${formatted}${trailing}`;
    },
  };
}

function nestedGroupValues(value) {
  const escaped = buildEscapeMap(value);
  const values = [];
  let cursor = 0;
  while (cursor < value.length) {
    cursor = skipWhitespaceAndComments(value, cursor, escaped);
    if (cursor >= value.length) break;
    const group = readBalancedGroup(
      value,
      value,
      cursor,
      "{",
      "}",
      escaped,
      escaped,
    );
    if (!group) return [];
    values.push(group.value);
    cursor = group.end;
  }
  return values;
}

function traceRaw(raw) {
  return raw.replace(/[\r\n]+/gu, " ");
}

function emitProgress(state, phase, path, extra = {}) {
  if (typeof state.onProgress !== "function") return;
  state.onProgress({ stage: "consolidation", phase, ...(path ? { path } : {}), ...extra });
}

function addWarning(state, code, message, details = {}) {
  state.warnings.push({ code, message, ...details });
}

function unresolved(state, code, owner, token, reference, label) {
  state.unresolvedReferences += 1;
  addWarning(
    state,
    code,
    `Could not resolve ${label} "${reference}" referenced from ${owner}; the original command was preserved.`,
    { path: owner, command: token.name, reference },
  );
}

function includeOnlyKey(reference) {
  const normalized = safePath(() => normalizeArchivePath(reference.trim()));
  return normalized ? withoutSourceExtension(normalized) : null;
}

function prepareIncludeOnly(text) {
  const tokens = scanLatex(text).filter(({ name }) => name === "includeonly");
  if (!tokens.length) return null;
  const values = tokens.at(-1).required[0].split(",");
  const keys = [];
  for (const value of values) {
    if (value.trim() === "") continue;
    if (!isStaticReference(value)) return null;
    const key = includeOnlyKey(value);
    if (!key) return null;
    keys.push(key);
  }
  return new Set(keys);
}

function isIncludedByIncludeOnly(state, reference, resolvedPath) {
  if (state.includeOnly === null) return true;
  const referenceKey = includeOnlyKey(reference);
  const resolvedKey = withoutSourceExtension(resolvedPath);
  return state.includeOnly.has(referenceKey) || state.includeOnly.has(resolvedKey);
}

function subfileBounds(text) {
  const begin = scanLatex(text).find(
    (token) => token.name === "begin" && token.required[0].trim() === "document",
  );
  if (!begin) return null;
  const end = scanAdditionalLatex(text).find(
    (token) =>
      token.name === "end" &&
      token.required[0].trim() === "document" &&
      token.start >= begin.end,
  );
  return end ? { start: begin.end, end: end.start } : null;
}

function cyclePlaceholder(raw, path) {
  return `% FlatTeX: circular inclusion omitted for ${path}: ${traceRaw(raw)}\n`;
}

function inlineTrace(path, value, includePageBoundaries) {
  const prefix = (includePageBoundaries ? "\\clearpage\n" : "") + `% BEGIN inlined: ${path}\n`;
  const suffix = `\n% END inlined: ${path}\n` + (includePageBoundaries ? "\n\\clearpage\n" : "");
  if (typeof value === "string") return prefix + value + suffix;
  return {
    text: prefix + value.text + suffix,
    spans: value.spans.map((span) => ({ ...span, start: span.start + prefix.length, end: span.end + prefix.length })),
  };
}

function ensureExpandedTextSize(length, owner) {
  if (length > LIMITS.expandedTextCodeUnits) {
    throw diagnostic("expanded_output_size", owner);
  }
}

async function readSourceText(archive, path) {
  ensureSourceEntryTextSize(archive.entries.get(path), path);
  const text = await archive.readText(path);
  ensureSourceTextSize(text, path);
  return text;
}

function createAttachmentMarkerPrefix() {
  const nonce = new Uint8Array(16);
  globalThis.crypto.getRandomValues(nonce);
  const encoded = Array.from(nonce, (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  return `${ATTACHMENT_MARKER_NAMESPACE}${encoded}_`;
}

function localLooking(reference) {
  return /[/.]/u.test(reference);
}

function attachmentKey(path, kind) {
  return kind === "listing" ? `${path}\0listing` : path;
}

async function ensureAttachment(state, path, kind) {
  const key = attachmentKey(path, kind);
  const existing = state.attachmentRecords.get(key);
  if (existing) return existing;

  const isTextSupport =
    kind !== "listing" && TEXT_SUPPORT_EXTENSIONS.has(pathExtension(path));
  if (isTextSupport) {
    ensureSourceEntryTextSize(state.archive.entries.get(path), path);
  }

  const record = {
    key,
    kind,
    path,
    rawBytes: await state.archive.readBytes(path),
    outputName: null,
    transformedText: null,
    transformPromise: null,
  };
  state.attachmentRecords.set(key, record);
  emitProgress(state, "attachment", path);

  if (isTextSupport) {
    record.transformPromise = (async () => {
      const text = new TextDecoder().decode(record.rawBytes);
      ensureSourceTextSize(text, path);
      record.transformedText = await transformText(state, text, {
        owner: path,
        importContext: null,
        stack: [],
        mode: "support",
      });
    })();
    await record.transformPromise;
  }
  return record;
}

async function attachmentMarker(state, path, kind, flavor = "full") {
  const record = await ensureAttachment(state, path, kind);
  const marker = `${state.markerPrefix}${state.markerCounter}${ATTACHMENT_MARKER_SUFFIX}`;
  state.markerCounter += 1;
  state.markers.set(marker, { record, flavor });
  return marker;
}

async function inlineSource(state, path, context) {
  const { stack, raw, importContext, stripWrapper = false, include = false } = context;
  if (stack.includes(path)) {
    addWarning(
      state,
      "circular_inclusion",
      `Circular inclusion of ${path} was stopped at ${context.owner}.`,
      { path: context.owner, reference: path, stack: [...stack, path] },
    );
    return cyclePlaceholder(raw, path);
  }
  if (stack.length >= LIMITS.inclusionDepth) {
    throw diagnostic("inclusion_depth", path);
  }

  const isRoot = path === state.root && stack.length === 0;
  if (!isRoot) {
    if (state.sourceOccurrences >= LIMITS.inclusionOccurrences) {
      throw diagnostic("inclusion_occurrences", path);
    }
    state.sourceOccurrences += 1;
    state.sourceLayout?.push([context.owner, path]);
    if (!state.sourceFileSet.has(path)) {
      state.sourceFileSet.add(path);
      state.sourceFiles.push(path);
    }
  }
  emitProgress(state, "source", path);

  let text = context.preloadedText;
  if (text === undefined) text = await readSourceText(state.archive, path);
  const bounds = stripWrapper ? subfileBounds(text) : null;
  if (bounds) text = text.slice(bounds.start, bounds.end);
  const transformed = await transformText(state, text, {
    owner: path,
    importContext,
    stack: [...stack, path],
    mode: isRoot ? "root" : "source",
    sourceOffset: bounds?.start ?? 0,
  });
  return isRoot ? transformed : inlineTrace(path, transformed, include);
}

async function processSourceToken(state, token, context) {
  const isImport = token.name === "import" || token.name === "subimport";
  const reference = isImport ? token.required[1].trim() : token.required[0].trim();
  if (
    !isStaticReference(reference) ||
    (isImport && !isStaticReference(token.required[0]))
  ) {
    unresolved(state, "unresolved_source", context.owner, token, reference, "source");
    return token.raw;
  }

  const resolved = isImport
    ? resolveImportReference(
        state.archive,
        token,
        context.owner,
        context.importContext,
      )
    : resolveReference(
        state.archive,
        reference,
        context.owner,
        context.importContext,
        SOURCE_EXTENSIONS,
        true,
      );

  if (
    token.name === "include" &&
    state.includeOnly !== null &&
    (resolved
      ? !isIncludedByIncludeOnly(state, reference, resolved.path)
      : !state.includeOnly.has(includeOnlyKey(reference)))
  ) {
    return `% FlatTeX: excluded by \\includeonly: ${traceRaw(token.raw)}\n`;
  }
  if (!resolved) {
    unresolved(state, "unresolved_source", context.owner, token, reference, "source");
    return token.raw;
  }

  if (resolved.candidates.length > 1) {
    addWarning(
      state,
      "ambiguous_source",
      `Multiple source files matched "${reference}" from ${context.owner}; ${resolved.path} was selected by extension preference.`,
      {
        path: context.owner,
        command: token.name,
        reference,
        selected: resolved.path,
        candidates: resolved.candidates,
      },
    );
  }

  if (!SOURCE_EXTENSIONS.includes(pathExtension(resolved.path))) {
    const marker = await attachmentMarker(state, resolved.path, "support");
    return isImport
      ? `\\input{${marker}}`
      : replaceRequiredArgument(token.raw, 0, marker);
  }

  return inlineSource(state, resolved.path, {
    owner: context.owner,
    stack: context.stack,
    raw: token.raw,
    importContext: isImport ? resolved.importContext : context.importContext,
    stripWrapper: token.name === "subfile",
    include: token.name === "include",
  });
}

async function processBibliographyToken(state, token, context) {
  const references =
    token.name === "bibliography"
      ? token.required[0].split(",")
      : [token.required[0]];
  if (
    references.some((value) =>
      isStaticReference(value.trim().replace(/^file:/u, "")),
    )
  ) {
    state.bibliographyDeclarationSeen = true;
    state.bibliographySystems.add(
      token.name === "bibliography" ? "bibtex" : "biblatex",
    );
  }
  const resolvedPaths = [];
  const unresolvedValues = [];

  for (const value of references) {
    const reference = value.trim().replace(/^file:/u, "");
    if (!isStaticReference(reference)) {
      unresolvedValues.push(value);
      unresolved(
        state,
        "unresolved_bibliography",
        context.owner,
        token,
        reference,
        "bibliography resource",
      );
      continue;
    }
    const resolved = resolveReference(
      state.archive,
      reference,
      context.owner,
      context.importContext,
      [".bib"],
    );
    if (!resolved) {
      unresolvedValues.push(value);
      unresolved(
        state,
        "unresolved_bibliography",
        context.owner,
        token,
        reference,
        "bibliography resource",
      );
      continue;
    }
    const path = resolved.path;
    const text = await readSourceText(state.archive, path);
    state.bibliographyResources.push({ path, text });
    state.bibliographyFiles.push(path);
    resolvedPaths.push(path);
    emitProgress(state, "bibliography", path);
  }

  if (!resolvedPaths.length) return token.raw;
  let replacement;
  if (!state.bibliographyRewritten) {
    state.bibliographyRewritten = true;
    const mergedReference = token.name === "bibliography" ? "references" : "references.bib";
    replacement = replaceRequiredArgument(
      token.raw,
      0,
      token.name === "bibliography" && unresolvedValues.length
        ? [mergedReference, ...unresolvedValues].join(",")
        : mergedReference,
    );
  } else {
    replacement = `% FlatTeX: merged bibliography declaration from ${resolvedPaths.join(", ")}: ${traceRaw(token.raw)}\n`;
    if (unresolvedValues.length) {
      replacement += replaceRequiredArgument(
        token.raw,
        0,
        unresolvedValues.join(","),
      );
    }
  }
  return replacement;
}

async function processMediaToken(state, token, context) {
  const reference = token.required[0].trim();
  const extensions = token.name === "includepdf" ? [".pdf"] : MEDIA_EXTENSIONS;
  if (!isStaticReference(reference)) {
    unresolved(state, "unresolved_media", context.owner, token, reference, "media");
    return token.raw;
  }
  let resolved = resolveReference(
    state.archive,
    reference,
    context.owner,
    context.importContext,
    extensions,
  );
  if (!resolved) {
    for (const directory of state.graphicPaths) {
      const base = safePath(() => resolveFromDirectory(reference, directory));
      if (!base) continue;
      const candidates = extensionCandidates(base, reference, extensions).filter(
        (path) => state.archive.entries.has(path),
      );
      if (candidates.length) {
        resolved = { path: candidates[0], candidates };
        break;
      }
    }
  }
  if (!resolved) {
    unresolved(state, "unresolved_media", context.owner, token, reference, "media");
    return token.raw;
  }
  if (resolved.candidates.length > 1) {
    addWarning(
      state,
      "ambiguous_media",
      `Multiple media files matched "${reference}" from ${context.owner}; ${resolved.path} was selected by extension preference.`,
      {
        path: context.owner,
        command: token.name,
        reference,
        selected: resolved.path,
        candidates: resolved.candidates,
      },
    );
  }
  if (state.omitMedia) {
    state.omittedAttachmentPaths.add(resolved.path);
    state.attachmentOmissionOccurrences += 1;
    state.needsOmittedMediaHelper = true;
    addWarning(
      state,
      "media_omitted",
      `Media attachment ${resolved.path} was replaced by a visible placeholder.`,
      { path: context.owner, command: token.name, reference: resolved.path },
    );
    const replacement = `\\FlatTeXOmittedAttachment{${resolved.path}}`;
    if (state.mediaEdits) {
      if (state.mediaEdits.length >= 10000) {
        state.spanLimitReached = true;
      } else {
        const offset = context.sourceOffset ?? 0;
        state.mediaEdits.push({
          path: context.owner,
          mediaPath: resolved.path,
          start: offset + token.start,
          end: offset + token.end,
          original: token.raw,
          replacement,
        });
      }
    }
    return replacement;
  }
  const marker = await attachmentMarker(state, resolved.path, "media");
  return replaceRequiredArgument(token.raw, 0, marker);
}

async function resolveSupportItem(state, reference, token, context, extension, flavor) {
  if (!isStaticReference(reference)) return null;
  const resolved = resolveReference(
    state.archive,
    reference,
    context.owner,
    context.importContext,
    [extension],
  );
  if (!resolved) return null;
  state.needsAttachmentPathHelper = true;
  return attachmentMarker(state, resolved.path, "support", flavor);
}

async function processSupportToken(state, token, context) {
  const isClass = token.name === "documentclass";
  const extension = isClass ? ".cls" : ".sty";
  const flavor = isClass ? "class" : "package";
  const parts = token.required[0].split(",");
  let changed = false;

  for (let index = 0; index < parts.length; index += 1) {
    const match = /^(\s*)(.*?)(\s*)$/u.exec(parts[index]);
    const reference = match[2];
    const marker = await resolveSupportItem(
      state,
      reference,
      token,
      context,
      extension,
      flavor,
    );
    if (marker) {
      parts[index] = `${match[1]}${marker}${match[3]}`;
      changed = true;
    } else if (localLooking(reference) && isStaticReference(reference)) {
      unresolved(
        state,
        "unresolved_support",
        context.owner,
        token,
        reference,
        isClass ? "local document class" : "local package",
      );
    }
  }
  return changed ? replaceRequiredArgument(token.raw, 0, parts.join(",")) : token.raw;
}

async function processBibliographyStyle(state, token, context) {
  const reference = token.required[0].trim();
  if (!isStaticReference(reference)) return token.raw;
  const resolved = resolveReference(
    state.archive,
    reference,
    context.owner,
    context.importContext,
    [".bst"],
  );
  if (!resolved) {
    if (localLooking(reference)) {
      unresolved(
        state,
        "unresolved_support",
        context.owner,
        token,
        reference,
        "local bibliography style",
      );
    }
    return token.raw;
  }
  const marker = await attachmentMarker(state, resolved.path, "support", "bst");
  return replaceRequiredArgument(token.raw, 0, marker);
}

function warnAmbiguousAttachment(state, token, context, reference, resolved, kind) {
  if (resolved.candidates.length < 2) return;
  addWarning(
    state,
    `ambiguous_${kind}`,
    `Multiple ${kind} files matched "${reference}" from ${context.owner}; ${resolved.path} was selected by extension preference.`,
    {
      path: context.owner,
      command: token.name,
      reference,
      selected: resolved.path,
      candidates: resolved.candidates,
    },
  );
}

function warnDynamicFontValue(state, token, context, value, label) {
  state.unresolvedReferences += 1;
  addWarning(
    state,
    "unresolved_attachment",
    `The dynamic ${label} "${value}" in ${context.owner} could not be resolved statically and was preserved.`,
    {
      path: context.owner,
      command: token.name,
      reference: value,
      kind: "font",
    },
  );
}

function fontReference(pathValue, reference) {
  return pathValue === null ? reference : `${pathValue}${reference}`;
}

function fontExtensions(reference, extensionValue) {
  if (hasExplicitExtension(reference)) return FONT_EXTENSIONS;
  return extensionValue === null ? FONT_EXTENSIONS : [extensionValue];
}

function resolveFontReference(
  state,
  token,
  context,
  reference,
  pathValue,
  extensionValue,
) {
  const combined = fontReference(pathValue, reference);
  const resolved = resolveReference(
    state.archive,
    combined,
    context.owner,
    context.importContext,
    fontExtensions(reference, extensionValue),
  );
  if (resolved) {
    warnAmbiguousAttachment(state, token, context, combined, resolved, "font");
  }
  return resolved;
}

async function processFontToken(state, token, context) {
  const optionSegments = token.optional.length
    ? splitTopLevelOptions(token.optional[0])
    : [];
  const options = optionSegments.map(fontOption);
  let pathOption = null;
  let extensionOption = null;
  for (let index = 0; index < options.length; index += 1) {
    if (options[index]?.key === "path") pathOption = { index, ...options[index] };
    if (options[index]?.key === "extension") {
      extensionOption = { index, ...options[index] };
    }
  }

  let pathValue = null;
  if (pathOption) {
    if (!isStaticReference(pathOption.value)) {
      warnDynamicFontValue(state, token, context, pathOption.value, "font path");
      return token.raw;
    }
    pathValue = pathOption.value;
  }

  let extensionValue = null;
  if (extensionOption) {
    const rawExtension = extensionOption.value.startsWith(".")
      ? extensionOption.value
      : `.${extensionOption.value}`;
    extensionValue = rawExtension.toLowerCase();
    if (
      !isStaticReference(extensionOption.value) ||
      !FONT_EXTENSIONS.includes(extensionValue)
    ) {
      warnDynamicFontValue(
        state,
        token,
        context,
        extensionOption.value,
        "font extension",
      );
      return token.raw;
    }
  }

  const primaryReference = token.required[0].trim();
  if (!isStaticReference(primaryReference)) {
    warnDynamicFontValue(
      state,
      token,
      context,
      primaryReference,
      "font reference",
    );
    return token.raw;
  }

  const resolvedFaces = new Map();
  const patternStem = primaryReference.replace(/\.(?:otf|ttf|woff2?)$/iu, "");
  let prefixDependentValueUnresolved = false;
  let uprightResolved = false;
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!option || !FONT_FACE_OPTION_KEYS.has(option.key)) continue;
    if (!isStaticReference(option.value)) {
      warnDynamicFontValue(
        state,
        token,
        context,
        option.value,
        `${option.key} value`,
      );
      prefixDependentValueUnresolved ||= pathValue !== null || extensionValue !== null;
      continue;
    }
    const expandedReference = option.value.replaceAll("*", patternStem);
    const resolved = resolveFontReference(
      state,
      token,
      context,
      expandedReference,
      pathValue,
      extensionValue,
    );
    if (resolved) {
      resolvedFaces.set(index, resolved);
      uprightResolved ||= option.key === "uprightfont";
      continue;
    }
    if (pathValue !== null || extensionValue !== null || localLooking(option.value)) {
      unresolved(
        state,
        "unresolved_attachment",
        context.owner,
        token,
        fontReference(pathValue, expandedReference),
        "font face",
      );
    }
    prefixDependentValueUnresolved ||= pathValue !== null || extensionValue !== null;
  }

  const primaryResolved = resolveFontReference(
    state,
    token,
    context,
    primaryReference,
    pathValue,
    extensionValue,
  );
  if (!primaryResolved) {
    const primaryExpectedLocal =
      pathValue !== null || extensionValue !== null || localLooking(primaryReference);
    if (primaryExpectedLocal && !uprightResolved) {
      unresolved(
        state,
        "unresolved_attachment",
        context.owner,
        token,
        fontReference(pathValue, primaryReference),
        "font",
      );
      return token.raw;
    }
  }
  if (prefixDependentValueUnresolved) return token.raw;

  const rewrittenOptions = [];
  for (let index = 0; index < optionSegments.length; index += 1) {
    const option = options[index];
    if (option?.key === "path" || option?.key === "extension") continue;
    const resolved = resolvedFaces.get(index);
    if (!resolved) {
      rewrittenOptions.push(optionSegments[index]);
      continue;
    }
    const marker = await attachmentMarker(state, resolved.path, "support");
    rewrittenOptions.push(option.withValue(marker));
  }

  let rewritten = token.raw;
  if (token.optional.length) {
    rewritten = replaceOptionalArgument(
      rewritten,
      0,
      rewrittenOptions.length ? rewrittenOptions.join(",") : null,
      { leadingControlSequence: Boolean(token.spec.leadingControlSequence) },
    );
  }
  if (!primaryResolved) return rewritten;
  const primaryMarker = await attachmentMarker(state, primaryResolved.path, "support");
  return replaceRequiredArgument(
    rewritten,
    0,
    primaryMarker,
    { leadingControlSequence: Boolean(token.spec.leadingControlSequence) },
  );
}

async function processAdditionalToken(state, token, context) {
  const { spec } = token;
  if (spec.kind === "structural") return token.raw;
  if (spec.kind === "font") return processFontToken(state, token, context);
  if (spec.kind === "graphic-path") {
    const directories = [];
    for (const value of nestedGroupValues(token.required[0])) {
      const reference = value.trim();
      if (!isStaticReference(reference)) continue;
      directories.push(
        ...referenceBases(reference, context.owner, context.importContext),
      );
    }
    if (directories.length) {
      state.graphicPaths = unique(directories);
    } else {
      addWarning(
        state,
        "unresolved_graphicspath",
        `The graphicspath declaration in ${context.owner} was preserved but could not be resolved statically.`,
        { path: context.owner, command: token.name },
      );
    }
    return token.raw;
  }
  const reference = token.required[spec.argument].trim();
  if (!isStaticReference(reference)) {
    unresolved(
      state,
      spec.kind === "bib-support" ? "unresolved_support" : "unresolved_attachment",
      context.owner,
      token,
      reference,
      spec.kind,
    );
    return token.raw;
  }

  let extensions;
  if (spec.kind === "listing") extensions = ["", ".tex", ".ltx"];
  else if (spec.kind === "font") extensions = FONT_EXTENSIONS;
  else if (spec.kind === "bib-support") extensions = spec.extensions;
  else extensions = [""];

  const resolved = resolveReference(
    state.archive,
    reference,
    context.owner,
    context.importContext,
    extensions,
    spec.kind === "listing" || spec.kind === "data",
  );
  if (!resolved) {
    if (spec.kind !== "font" || localLooking(reference)) {
      unresolved(
        state,
        spec.kind === "bib-support" ? "unresolved_support" : "unresolved_attachment",
        context.owner,
        token,
        reference,
        spec.kind,
      );
    }
    return token.raw;
  }

  if (spec.kind === "listing") {
    warnAmbiguousAttachment(
      state,
      token,
      context,
      reference,
      resolved,
      "listing",
    );
  }

  const kind = spec.kind === "listing" ? "listing" : "support";
  const flavor = spec.kind === "bib-support" ? "bib-support" : "full";
  if (spec.kind === "bib-support") state.needsAttachmentPathHelper = true;
  const marker = await attachmentMarker(state, resolved.path, kind, flavor);
  return replaceRequiredArgument(token.raw, spec.argument, marker);
}

async function processToken(state, token, context) {
  if (token.spec) return processAdditionalToken(state, token, context);
  if (["input", "include", "subfile", "import", "subimport"].includes(token.name)) {
    return processSourceToken(state, token, context);
  }
  if (token.name === "includeonly") {
    if (
      token.required[0]
        .split(",")
        .filter((value) => value.trim() !== "")
        .every(isStaticReference)
    ) {
      return `% FlatTeX: applied ${traceRaw(token.raw)}\n`;
    }
    unresolved(
      state,
      "unresolved_source",
      context.owner,
      token,
      token.required[0],
      "include-only list",
    );
    return token.raw;
  }
  if (token.name === "bibliography" || token.name === "addbibresource") {
    return processBibliographyToken(state, token, context);
  }
  if (token.name === "includegraphics" || token.name === "includepdf") {
    return processMediaToken(state, token, context);
  }
  if (["documentclass", "usepackage", "RequirePackage"].includes(token.name)) {
    return processSupportToken(state, token, context);
  }
  if (token.name === "bibliographystyle") {
    return processBibliographyStyle(state, token, context);
  }
  return token.raw;
}

async function transformText(state, text, context) {
  const malformed = findMalformedDependency(text);
  if (malformed) {
    if (
      context.mode === "root" &&
      (malformed.name === "documentclass" || malformed.name === "begin")
    ) {
      throw diagnostic("structurally_unscannable_root", context.owner);
    }
    const snippetEnd = Math.min(text.length, malformed.start + 256);
    state.unresolvedReferences += 1;
    addWarning(
      state,
      "malformed_dependency",
      `The malformed ${malformed.name} command in ${context.owner} was preserved without traversal.`,
      {
        path: context.owner,
        command: malformed.name,
        raw: text.slice(malformed.start, snippetEnd),
        truncated: snippetEnd < text.length,
        offset: malformed.start,
      },
    );
  }
  const tokens = [...scanLatex(text), ...scanAdditionalLatex(text)]
    .filter((token) => !malformed || token.start < malformed.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const output = [];
  const spans = state.trackSourceSpans && context.mode !== "support" ? [] : null;
  let outputLength = 0;
  const append = (value, sourceStart) => {
    const text = typeof value === "string" ? value : value.text;
    if (spans && !state.spanLimitReached) {
      if (sourceStart !== undefined) {
        appendSourceSpan(spans, {
          start: outputLength,
          end: outputLength + text.length,
          path: context.owner,
          sourceStart: sourceStart + context.sourceOffset,
        });
        state.spanWork += 1;
      } else if (typeof value !== "string") {
        for (const span of value.spans) appendSourceSpan(spans, span, outputLength);
        state.spanWork += value.spans.length;
      }
      if (state.spanWork > 200000) state.spanLimitReached = true;
    }
    outputLength += text.length;
    ensureExpandedTextSize(outputLength, context.owner);
    output.push(text);
  };
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor) continue;
    append(text.slice(cursor, token.start), cursor);
    const replacement = await processToken(state, token, context);
    append(replacement, replacement === token.raw ? token.start : undefined);
    cursor = token.end;
  }
  append(text.slice(cursor), cursor);
  const joined = output.join("");
  return spans ? { text: joined, spans } : joined;
}

function sanitizeFilename(value) {
  const normalized = value.normalize("NFKD").replace(/[\u0300-\u036f]/gu, "");
  const sanitized = normalized
    .replace(/[^A-Za-z\d._-]+/gu, "_")
    .replace(/_+/gu, "_")
    .replace(/^[_ .-]+|[_ .-]+$/gu, "");
  return sanitized || "attachment";
}

function outputBasename(record) {
  let basename = sanitizeFilename(pathBasename(record.path));
  if (FORBIDDEN_ATTACHMENT_EXTENSIONS.test(basename)) basename += ".txt";
  return basename;
}

function shortContentHash(bytes) {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function insertBeforeExtension(filename, suffix) {
  const dot = filename.lastIndexOf(".");
  return dot <= 0
    ? `${filename}${suffix}`
    : `${filename.slice(0, dot)}${suffix}${filename.slice(dot)}`;
}

function assignAttachmentNames(state) {
  const records = [...state.attachmentRecords.values()].sort((left, right) =>
    compareCodeUnits(left.path, right.path) || compareCodeUnits(left.kind, right.kind),
  );
  const groups = new Map();
  for (const record of records) {
    const basename = outputBasename(record);
    const key = basename.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ record, basename });
  }

  const used = new Set();
  let renamed = 0;
  for (const group of groups.values()) {
    const colliding = group.length > 1;
    const preliminary = group.map(({ record, basename }) => {
      if (!colliding) return basename;
      const parent = sanitizeFilename(pathDirectory(record.path).replaceAll("/", "_"));
      return `${parent}_${basename}`;
    });
    const preliminaryCounts = new Map();
    for (const candidate of preliminary) {
      const key = candidate.toLowerCase();
      preliminaryCounts.set(key, (preliminaryCounts.get(key) ?? 0) + 1);
    }

    for (let index = 0; index < group.length; index += 1) {
      const { record, basename } = group[index];
      let candidate = preliminary[index];
      if ((preliminaryCounts.get(candidate.toLowerCase()) ?? 0) > 1) {
        candidate = insertBeforeExtension(
          candidate,
          `_${shortContentHash(record.rawBytes)}`,
        );
      }
      const hash = shortContentHash(record.rawBytes);
      let uniqueCandidate = candidate;
      let sequence = 2;
      while (used.has(uniqueCandidate.toLowerCase())) {
        uniqueCandidate = insertBeforeExtension(candidate, `_${hash}_${sequence}`);
        sequence += 1;
      }
      record.outputName = uniqueCandidate;
      used.add(uniqueCandidate.toLowerCase());
      if (colliding || uniqueCandidate !== pathBasename(record.path)) renamed += 1;
    }
  }
  return { records, renamed };
}

function markerReference(record, flavor) {
  let reference = `attachments/${record.outputName}`;
  if (["class", "package", "bst", "bib-support"].includes(flavor)) {
    reference = reference.replace(/\.(?:cls|sty|bst|bbx|cbx|dbx|lbx)$/iu, "");
  }
  return reference;
}

function replaceMarkers(state, text, owner, edits) {
  const output = [];
  let outputLength = 0;
  let cursor = 0;

  const append = (value) => {
    const nextLength = outputLength + value.length;
    ensureExpandedTextSize(nextLength, owner);
    outputLength = nextLength;
    if (value) output.push(value);
  };

  while (cursor < text.length) {
    const markerStart = text.indexOf(state.markerPrefix, cursor);
    if (markerStart === -1) {
      append(text.slice(cursor));
      cursor = text.length;
      break;
    }

    const markerIdStart = markerStart + state.markerPrefix.length;
    let suffixStart = markerIdStart;
    while (
      suffixStart < text.length &&
      text.charCodeAt(suffixStart) >= 48 &&
      text.charCodeAt(suffixStart) <= 57
    ) {
      suffixStart += 1;
    }
    if (
      suffixStart === markerIdStart ||
      !text.startsWith(ATTACHMENT_MARKER_SUFFIX, suffixStart)
    ) {
      append(text.slice(cursor, markerIdStart));
      cursor = markerIdStart;
      continue;
    }

    const markerEnd = suffixStart + ATTACHMENT_MARKER_SUFFIX.length;
    const marker = text.slice(markerStart, markerEnd);
    const target = state.markers.get(marker);
    if (!target) {
      append(text.slice(cursor, markerEnd));
      cursor = markerEnd;
      continue;
    }

    append(text.slice(cursor, markerStart));
    const reference = markerReference(target.record, target.flavor);
    edits?.push({ start: markerStart, end: markerEnd, length: reference.length });
    append(reference);
    cursor = markerEnd;
  }

  return output.join("");
}

export const OMITTED_MEDIA_PREAMBLE = String.raw`% FlatTeX visible omitted-media placeholder
\providecommand{\FlatTeXOmittedAttachment}[1]{\fbox{\texttt{\detokenize{Omitted attachment: #1}}}}`;

function injectPreambleHelpers(state, text, edits) {
  const helpers = [];
  if (state.needsAttachmentPathHelper) {
    helpers.push(String.raw`% FlatTeX local support lookup
\makeatletter
\providecommand\input@path{}
\let\FlatTeXOriginalInputPath\input@path
\def\FlatTeXAttachmentPath{{attachments/}}
\edef\input@path{\FlatTeXAttachmentPath\FlatTeXOriginalInputPath}
\makeatother`);
  }
  if (state.needsOmittedMediaHelper) {
    helpers.push(OMITTED_MEDIA_PREAMBLE);
  }
  if (!helpers.length) return text;

  const tokens = scanLatex(text);
  const documentClass = tokens.find(({ name }) => name === "documentclass");
  const documentBegin = tokens.find(
    (token) => token.name === "begin" && token.required[0].trim() === "document",
  );
  const insertion = documentClass?.end ?? documentBegin?.start ?? 0;
  const block = `\n${helpers.join("\n")}\n`;
  edits?.push({ start: insertion, end: insertion, length: block.length });
  return text.slice(0, insertion) + block + text.slice(insertion);
}

async function inferredBibliographies(state) {
  if (state.bibliographyDeclarationSeen) return;
  const paths = [...state.archive.entries.keys()]
    .filter((path) => /\.bib$/iu.test(path))
    .sort(compareCodeUnits);
  if (!paths.length) return;
  state.bibliographyInferred = true;
  addWarning(
    state,
    "bibliography_inferred",
    "No active static bibliography declaration was found; all bibliography files were merged in normalized path order.",
    { paths },
  );
  for (const path of paths) {
    const text = await readSourceText(state.archive, path);
    state.bibliographyFiles.push(path);
    state.bibliographyResources.push({ path, text });
    emitProgress(state, "bibliography", path, { inferred: true });
  }
}

function initialState({ archive, root, omitMedia, onProgress, trackLayout, trackSourceSpans }) {
  return {
    archive,
    root,
    omitMedia: Boolean(omitMedia),
    onProgress,
    trackSourceSpans,
    sourceLayout: trackLayout || trackSourceSpans ? [] : null,
    mediaEdits: trackSourceSpans && omitMedia ? [] : null,
    spanWork: 0,
    spanLimitReached: false,
    warnings: [],
    unresolvedReferences: 0,
    includeOnly: null,
    sourceFiles: [],
    sourceFileSet: new Set(),
    sourceOccurrences: 0,
    bibliographyDeclarationSeen: false,
    bibliographyRewritten: false,
    bibliographyResources: [],
    bibliographyFiles: [],
    bibliographySystems: new Set(),
    bibliographyInferred: false,
    attachmentRecords: new Map(),
    omittedAttachmentPaths: new Set(),
    attachmentOmissionOccurrences: 0,
    markers: new Map(),
    markerPrefix: createAttachmentMarkerPrefix(),
    markerCounter: 0,
    needsAttachmentPathHelper: false,
    needsOmittedMediaHelper: false,
    graphicPaths: [],
  };
}

function validateInput(archive, root) {
  if (
    !archive ||
    !(archive.entries instanceof Map) ||
    typeof archive.readText !== "function" ||
    typeof archive.readBytes !== "function"
  ) {
    throw diagnostic("invalid_project_archive");
  }
  const normalizedRoot = safePath(() => normalizeArchivePath(root));
  if (!normalizedRoot || !archive.entries.has(normalizedRoot)) {
    throw diagnostic("root_not_found", String(root ?? ""));
  }
  return normalizedRoot;
}

export async function consolidateProject({
  archive,
  root,
  omitMedia = false,
  trackLayout = false,
  trackSourceSpans = false,
  onProgress,
} = {}) {
  const normalizedRoot = validateInput(archive, root);
  const state = initialState({
    archive,
    root: normalizedRoot,
    omitMedia,
    onProgress,
    trackLayout,
    trackSourceSpans,
  });
  emitProgress(state, "start", normalizedRoot);

  ensureSourceEntryTextSize(archive.entries.get(normalizedRoot), normalizedRoot);
  const rootBytes = await archive.readBytes(normalizedRoot);
  let rootText;
  try {
    rootText = new TextDecoder("utf-8", { fatal: true }).decode(rootBytes);
  } catch (error) {
    throw diagnostic("unreadable_root_encoding", normalizedRoot, { cause: error });
  }
  ensureSourceTextSize(rootText, normalizedRoot);
  state.includeOnly = prepareIncludeOnly(rootText);
  const expanded = await inlineSource(state, normalizedRoot, {
    owner: normalizedRoot,
    stack: [],
    raw: "",
    importContext: null,
    preloadedText: rootText,
  });
  let mainTex = typeof expanded === "string" ? expanded : expanded.text;
  let sourceSpans = !state.spanLimitReached && typeof expanded !== "string" ? expanded.spans : null;

  await inferredBibliographies(state);
  if (state.bibliographySystems.size > 1) {
    addWarning(
      state,
      "mixed_bibliography_systems",
      "Both BibTeX and biblatex declarations were active; the first declaration style was retained for references.bib.",
      { systems: [...state.bibliographySystems] },
    );
  }

  const bibliography = mergeBibliographies(state.bibliographyResources);
  state.warnings.push(...bibliography.warnings);
  await Promise.all(
    [...state.attachmentRecords.values()]
      .map(({ transformPromise }) => transformPromise)
      .filter(Boolean),
  );

  const { records, renamed } = assignAttachmentNames(state);
  const helperEdits = sourceSpans && [];
  const expandedLength = mainTex.length;
  mainTex = injectPreambleHelpers(state, mainTex, helperEdits || undefined);
  if (sourceSpans) sourceSpans = rebaseSourceSpans(sourceSpans, helperEdits, expandedLength);
  ensureExpandedTextSize(mainTex.length, normalizedRoot);
  const attachmentEdits = sourceSpans && [];
  const preReplacementLength = mainTex.length;
  mainTex = replaceMarkers(state, mainTex, normalizedRoot, attachmentEdits || undefined);
  if (sourceSpans) sourceSpans = rebaseSourceSpans(sourceSpans, attachmentEdits, preReplacementLength);

  const attachments = new Map();
  for (const record of [...records].sort((left, right) =>
    compareCodeUnits(left.outputName, right.outputName),
  )) {
    const contents =
      record.transformedText === null
        ? record.rawBytes.slice()
        : encoder.encode(replaceMarkers(state, record.transformedText, record.path));
    const outputPath = `attachments/${record.outputName}`;
    if (FORBIDDEN_ATTACHMENT_EXTENSIONS.test(outputPath)) {
      throw diagnostic("unsafe_output_path", outputPath);
    }
    attachments.set(outputPath, contents);
  }

  const attachmentRenameMap = Object.fromEntries(
    records
      .filter((record) => record.outputName !== pathBasename(record.path))
      .map((record) => [record.path, `attachments/${record.outputName}`]),
  );

  const summary = {
    root: normalizedRoot,
    sourceFiles: [...state.sourceFiles],
    sourceFileCount: state.sourceFiles.length,
    sourceOccurrences: state.sourceOccurrences,
    bibliographyFiles: [...state.bibliographyFiles],
    bibliographyEntryCount: bibliography.entryCount,
    bibliographyIdenticalDuplicates: bibliography.identicalDuplicates,
    bibliographyConflicts: bibliography.conflicts.length,
    bibliographyInferred: state.bibliographyInferred,
    attachmentFiles: [...attachments.keys()],
    attachmentsIncluded: attachments.size,
    attachmentsRenamed: renamed,
    attachmentRenameMap,
    attachmentsOmitted: state.omittedAttachmentPaths.size,
    attachmentOmissionOccurrences: state.attachmentOmissionOccurrences,
    unresolvedReferences: state.unresolvedReferences,
  };
  emitProgress(state, "complete", normalizedRoot, { summary });

  return {
    mainTex,
    referencesBib: bibliography.text,
    attachments,
    summary,
    warnings: state.warnings,
    ...(state.sourceLayout ? { sourceLayout: state.sourceLayout } : {}),
    ...(trackSourceSpans ? { sourceSpans, mediaEdits: state.mediaEdits ?? [] } : {}),
  };
}
