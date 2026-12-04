export const LITERAL_ENVIRONMENTS = Object.freeze([
  "verbatim",
  "verbatim*",
  "lstlisting",
  "lstlisting*",
  "minted",
  "Verbatim",
  "BVerbatim",
  "LVerbatim",
  "SaveVerbatim",
  "VerbatimOut",
  "comment",
]);

const literalEnvironments = new Set(LITERAL_ENVIRONMENTS);

const PRIMITIVE_CONDITIONALS = new Set([
  "if",
  "ifabsdim",
  "ifabsnum",
  "ifcase",
  "ifcat",
  "ifcsname",
  "ifdefined",
  "ifdim",
  "ifeof",
  "iffalse",
  "iffontchar",
  "ifhbox",
  "ifhmode",
  "ifincsname",
  "ifinner",
  "ifmmode",
  "ifnum",
  "ifodd",
  "ifprimitive",
  "iftrue",
  "ifvbox",
  "ifvmode",
  "ifvoid",
  "ifx",
]);

const REQUIRED_GROUPS = new Map([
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
]);

function buildEscapeMap(text) {
  const escaped = new Uint8Array(text.length);
  let backslashes = 0;

  for (let index = 0; index < text.length; index += 1) {
    escaped[index] = backslashes % 2;
    if (text[index] === "\\") {
      backslashes += 1;
    } else {
      backslashes = 0;
    }
  }

  return escaped;
}

function readControlWord(text, escaped, start) {
  if (text[start] !== "\\" || escaped[start]) return null;

  let end = start + 1;
  while (end < text.length && /[A-Za-z@]/.test(text[end])) end += 1;
  if (end === start + 1) return null;

  return { name: text.slice(start + 1, end), end };
}

function skipLine(text, start) {
  let end = start;
  while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end += 1;
  return end;
}

function includeLineBreak(text, end) {
  if (text[end] === "\r") {
    end += 1;
    if (text[end] === "\n") end += 1;
  } else if (text[end] === "\n") {
    end += 1;
  }
  return end;
}

function skipWhitespaceAndComments(text, escaped, start) {
  let cursor = start;
  while (cursor < text.length) {
    while (/\s/.test(text[cursor] ?? "")) cursor += 1;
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

function skipVerb(text, commandEnd) {
  let delimiterIndex = commandEnd;
  if (text[delimiterIndex] === "*") delimiterIndex += 1;

  const codePoint = text.codePointAt(delimiterIndex);
  if (codePoint === undefined) return commandEnd;

  const delimiter = String.fromCodePoint(codePoint);
  if (/\s/.test(delimiter)) return commandEnd;

  const contentStart = delimiterIndex + delimiter.length;
  const close = text.indexOf(delimiter, contentStart);
  return close === -1 ? skipLine(text, contentStart) : close + delimiter.length;
}

function readSimpleGroup(text, escaped, start) {
  if (text[start] !== "{") return null;

  let depth = 1;
  let cursor = start + 1;
  while (cursor < text.length) {
    if (escaped[cursor]) {
      cursor += 1;
      continue;
    }
    if (text[cursor] === "%") {
      cursor = skipLine(text, cursor + 1);
      continue;
    }
    if (text[cursor] === "{") depth += 1;
    if (text[cursor] === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          value: semanticArgumentValue(text, escaped, start + 1, cursor),
          end: cursor + 1,
        };
      }
    }
    cursor += 1;
  }

  return null;
}

function readLiteralCloserCandidate(text, escaped, start, name) {
  const valueSegments = [];
  let segmentStart = start + 1;
  let cursor = segmentStart;

  while (cursor < text.length) {
    if (escaped[cursor]) {
      cursor += 1;
      continue;
    }
    if (text[cursor] === "%") {
      valueSegments.push(text.slice(segmentStart, cursor));
      cursor = skipLine(text, cursor + 1);
      if (text[cursor] === "\r") cursor += 1;
      if (text[cursor] === "\n") cursor += 1;
      segmentStart = cursor;
      continue;
    }
    if (text[cursor] === "}") {
      valueSegments.push(text.slice(segmentStart, cursor));
      return {
        end: cursor + 1,
        matches: valueSegments.join("").trim() === name,
      };
    }
    if (text[cursor] === "{") return { resume: cursor + 1 };
    if (readControlWord(text, escaped, cursor)) return { resume: cursor };
    cursor += 1;
  }

  return { resume: text.length };
}

function findLiteralEnvironmentCloser(text, escaped, start, name) {
  let cursor = start;
  while (cursor < text.length) {
    if (text[cursor] === "%" && !escaped[cursor]) {
      cursor = skipLine(text, cursor + 1);
      continue;
    }

    const command = readControlWord(text, escaped, cursor);
    if (!command) {
      cursor += 1;
      continue;
    }
    if (command.name !== "end") {
      cursor = command.end;
      continue;
    }

    const groupStart = skipWhitespaceAndComments(text, escaped, command.end);
    if (text[groupStart] !== "{") {
      cursor = groupStart;
      continue;
    }

    const candidate = readLiteralCloserCandidate(
      text,
      escaped,
      groupStart,
      name,
    );
    if (candidate.end !== undefined) {
      if (candidate.matches) return candidate.end;
      cursor = candidate.end;
    } else {
      cursor = candidate.resume;
    }
  }

  return text.length;
}

function literalEnvironmentEnd(text, escaped, commandEnd) {
  const cursor = skipWhitespaceAndComments(text, escaped, commandEnd);

  const environment = readSimpleGroup(text, escaped, cursor);
  const name = environment?.value.trim();
  if (!environment || !literalEnvironments.has(name)) return null;

  return findLiteralEnvironmentCloser(text, escaped, environment.end, name);
}

function falseBlockBounds(text, escaped, start) {
  let depth = 1;
  let cursor = start;
  let elseEnd = null;

  while (cursor < text.length) {
    if (text[cursor] === "%" && !escaped[cursor]) {
      cursor = skipLine(text, cursor + 1);
      continue;
    }

    const command = readControlWord(text, escaped, cursor);
    if (!command) {
      cursor += 1;
      continue;
    }

    if (command.name === "verb") {
      cursor = skipVerb(text, command.end);
      continue;
    }
    if (PRIMITIVE_CONDITIONALS.has(command.name)) {
      depth += 1;
    } else if (command.name === "fi") {
      depth -= 1;
      if (depth === 0) {
        return {
          falseEnd: elseEnd ?? command.end,
          closingStart: elseEnd === null ? null : cursor,
          end: command.end,
        };
      }
    } else if (command.name === "else" && depth === 1 && elseEnd === null) {
      elseEnd = command.end;
    }
    cursor = command.end;
  }

  return { falseEnd: text.length, closingStart: null, end: text.length };
}

function maskRange(characters, start, end) {
  for (let cursor = start; cursor < end; cursor += 1) {
    if (characters[cursor] !== "\n" && characters[cursor] !== "\r") {
      characters[cursor] = " ";
    }
  }
}

export function findIgnoredLatexRanges(text, escaped = buildEscapeMap(text)) {
  if (typeof text !== "string") throw new TypeError("LaTeX source must be a string");
  const ranges = [];
  let cursor = 0;

  while (cursor < text.length) {
    if (text[cursor] === "%" && !escaped[cursor]) {
      const end = includeLineBreak(text, skipLine(text, cursor + 1));
      ranges.push(Object.freeze({ start: cursor, end }));
      cursor = end;
      continue;
    }

    const command = readControlWord(text, escaped, cursor);
    if (!command) {
      cursor += 1;
      continue;
    }

    if (command.name === "verb") {
      const end = skipVerb(text, command.end);
      ranges.push(Object.freeze({ start: cursor, end }));
      cursor = end;
      continue;
    }

    if (command.name === "begin") {
      const end = literalEnvironmentEnd(text, escaped, command.end);
      if (end !== null) {
        ranges.push(Object.freeze({ start: cursor, end }));
        cursor = end;
        continue;
      }
    }

    if (command.name === "iffalse") {
      const bounds = falseBlockBounds(text, escaped, command.end);
      ranges.push(Object.freeze({ start: cursor, end: bounds.falseEnd }));
      if (bounds.closingStart !== null) {
        ranges.push(
          Object.freeze({ start: bounds.closingStart, end: bounds.end }),
        );
        cursor = bounds.falseEnd;
      } else {
        cursor = bounds.end;
      }
      continue;
    }

    cursor = command.end;
  }

  ranges.sort((left, right) => left.start - right.start || left.end - right.end);
  const merged = [];
  for (const range of ranges) {
    if (range.start >= range.end) continue;
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return Object.freeze(merged.map((range) => Object.freeze(range)));
}

export function maskIgnoredLatexRanges(
  text,
  escaped = buildEscapeMap(text),
  ranges = findIgnoredLatexRanges(text, escaped),
) {
  const characters = text.split("");
  for (const { start, end } of ranges) {
    maskRange(characters, start, end);
  }

  return characters.join("");
}

function skipWhitespace(text, start) {
  let cursor = start;
  while (/\s/.test(text[cursor] ?? "")) cursor += 1;
  return cursor;
}

function readBalancedGroup(
  masked,
  escaped,
  source,
  sourceEscaped,
  start,
  open,
  close,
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

export function scanLatex(text) {
  if (typeof text !== "string") throw new TypeError("LaTeX source must be a string");

  const sourceEscaped = buildEscapeMap(text);
  const masked = maskIgnoredLatexRanges(text, sourceEscaped);
  const escaped = buildEscapeMap(masked);
  const tokens = [];
  let cursor = 0;

  while (cursor < masked.length) {
    const command = readControlWord(masked, escaped, cursor);
    const requiredCount = command && REQUIRED_GROUPS.get(command.name);
    if (!command || requiredCount === undefined) {
      cursor += 1;
      continue;
    }

    let end = command.end;
    if (masked[end] === "*") end += 1;
    end = skipWhitespace(masked, end);

    const optional = [];
    let unterminatedGroup = false;
    while (masked[end] === "[") {
      const group = readBalancedGroup(
        masked,
        escaped,
        text,
        sourceEscaped,
        end,
        "[",
        "]",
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
      index < requiredCount && !unterminatedGroup;
      index += 1
    ) {
      const group = readBalancedGroup(
        masked,
        escaped,
        text,
        sourceEscaped,
        end,
        "{",
        "}",
      );
      if (!group) {
        unterminatedGroup = masked[end] === "{";
        break;
      }
      required.push(group.value);
      end = group.end;
      if (index < requiredCount - 1) end = skipWhitespace(masked, end);
    }

    if (required.length !== requiredCount) {
      const consumedArgument = optional.length > 0 || required.length > 0;
      cursor = unterminatedGroup
        ? masked.length
        : consumedArgument
          ? end
          : command.end;
      continue;
    }

    const tokenEnd = end;
    tokens.push({
      name: command.name,
      start: cursor,
      end: tokenEnd,
      required,
      optional,
      raw: text.slice(cursor, tokenEnd),
    });
    cursor = tokenEnd;
  }

  return tokens;
}
