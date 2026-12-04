const EMPTY_BIBLIOGRAPHY = "% No bibliography entries.\n";
const KEYLESS_TYPES = new Set(["comment", "preamble"]);

function emptyBibliographyResult() {
  return {
    text: EMPTY_BIBLIOGRAPHY,
    entryCount: 0,
    identicalDuplicates: 0,
    conflicts: [],
    warnings: [],
  };
}

function isWhitespace(character) {
  return /[\t\n\f\r ]/u.test(character);
}

function skipWhitespace(text, index) {
  while (index < text.length && isWhitespace(text[index])) index += 1;
  return index;
}

function skipLineComment(text, index) {
  const newline = text.indexOf("\n", index + 1);
  return newline === -1 ? text.length : newline + 1;
}

function withoutLineComments(text) {
  let uncommented = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\" && index + 1 < text.length) {
      uncommented += character + text[(index += 1)];
    } else if (character === "%") {
      index = skipLineComment(text, index) - 1;
    } else {
      uncommented += character;
    }
  }
  return uncommented;
}

function readEntryEnd(text, openerIndex) {
  const opener = text[openerIndex];
  const closer = opener === "{" ? "}" : ")";
  let delimiterDepth = 1;
  let braceDepth = opener === "{" ? 1 : 0;
  let quoted = false;

  for (let index = openerIndex + 1; index < text.length; index += 1) {
    const character = text[index];

    if (character === "\\") {
      index += 1;
      continue;
    }
    if (quoted) {
      if (character === '"') quoted = false;
      continue;
    }
    if (character === "%") {
      index = skipLineComment(text, index) - 1;
      continue;
    }

    if (opener === "{") {
      if (character === '"' && delimiterDepth === 1) {
        quoted = true;
      } else if (character === "{") {
        delimiterDepth += 1;
        braceDepth += 1;
      } else if (character === closer) {
        delimiterDepth -= 1;
        braceDepth -= 1;
        if (delimiterDepth === 0) return index + 1;
      }
      continue;
    }

    if (character === '"' && braceDepth === 0) {
      quoted = true;
    } else if (character === "{") {
      braceDepth += 1;
    } else if (character === "}" && braceDepth > 0) {
      braceDepth -= 1;
    } else if (braceDepth === 0 && character === opener) {
      delimiterDepth += 1;
    } else if (braceDepth === 0 && character === closer) {
      delimiterDepth -= 1;
      if (delimiterDepth === 0) return index + 1;
    }
  }

  return -1;
}

function readEntry(text, start) {
  let index = skipWhitespace(text, start + 1);
  const typeStart = index;
  while (index < text.length && /[A-Za-z]/u.test(text[index])) index += 1;
  if (index === typeStart) return null;

  const type = text.slice(typeStart, index).toLowerCase();
  index = skipWhitespace(text, index);
  const opener = text[index];
  if (opener !== "{" && opener !== "(") return null;

  const end = readEntryEnd(text, index);
  if (end === -1) return null;

  return {
    content: text.slice(index + 1, end - 1),
    end,
    raw: text.slice(start, end),
    type,
  };
}

function parseBibliography(text) {
  const tokens = [];
  let segmentStart = 0;
  let index = 0;

  while (index < text.length) {
    if (text[index] === "\\") {
      index += index + 1 < text.length ? 2 : 1;
      continue;
    }
    if (text[index] === "%") {
      index = skipLineComment(text, index);
      continue;
    }
    if (text[index] !== "@") {
      index += 1;
      continue;
    }

    const entry = readEntry(text, index);
    if (!entry) {
      index += 1;
      continue;
    }

    if (segmentStart < index) {
      tokens.push({ kind: "text", raw: text.slice(segmentStart, index) });
    }
    tokens.push({ kind: "entry", ...entry });
    index = entry.end;
    segmentStart = entry.end;
  }

  if (segmentStart < text.length) {
    tokens.push({ kind: "text", raw: text.slice(segmentStart) });
  }
  return tokens;
}

function findTopLevel(content, target) {
  let braceDepth = 0;
  let quoted = false;

  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (quoted) {
      if (character === '"') quoted = false;
      continue;
    }
    if (character === "%") {
      index = skipLineComment(content, index) - 1;
      continue;
    }
    if (character === '"' && braceDepth === 0) {
      quoted = true;
    } else if (character === "{") {
      braceDepth += 1;
    } else if (character === "}" && braceDepth > 0) {
      braceDepth -= 1;
    } else if (braceDepth === 0 && character === target) {
      return index;
    }
  }

  return -1;
}

function lowercaseAscii(value) {
  return value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
}

function entryIdentity(entry) {
  if (KEYLESS_TYPES.has(entry.type)) return null;

  const kind = entry.type === "string" ? "string" : "citation";
  const delimiter = kind === "string" ? "=" : ",";
  const delimiterIndex = findTopLevel(entry.content, delimiter);
  if (delimiterIndex === -1) return null;

  const key = withoutLineComments(
    entry.content.slice(0, delimiterIndex),
  ).trim();
  if (!key) return null;
  return {
    delimiterIndex,
    key,
    kind,
    lookupKey: kind === "string" ? lowercaseAscii(key) : key,
  };
}

function canonicalContent(content) {
  let canonical = "";
  let braceDepth = 0;
  let quoted = false;
  let pendingWhitespace = false;

  function append(character) {
    if (pendingWhitespace) {
      canonical += " ";
      pendingWhitespace = false;
    }
    canonical += character;
  }

  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];

    if (character === "\\") {
      append(character);
      if (index + 1 < content.length) append(content[(index += 1)]);
      continue;
    }
    if (quoted) {
      if (isWhitespace(character)) {
        pendingWhitespace = true;
      } else {
        append(character);
        if (character === '"') quoted = false;
      }
      continue;
    }
    if (character === "%") {
      index = skipLineComment(content, index) - 1;
      continue;
    }
    if (braceDepth > 0) {
      if (isWhitespace(character)) {
        pendingWhitespace = true;
      } else {
        append(character);
        if (character === "{") braceDepth += 1;
        if (character === "}") braceDepth -= 1;
      }
      continue;
    }

    pendingWhitespace = false;
    if (isWhitespace(character)) continue;
    canonical += character;
    if (character === '"') quoted = true;
    if (character === "{") braceDepth = 1;
  }

  return canonical;
}

function canonicalEntry(entry, identity) {
  if (identity.kind === "string") {
    const value = entry.content.slice(identity.delimiterIndex + 1);
    return `${entry.type}{${identity.lookupKey}=${canonicalContent(value)}}`;
  }
  return `${entry.type}{${canonicalContent(entry.content)}}`;
}

function safeLabel(value, fallback) {
  const label = String(value ?? fallback).replace(/[\r\n]+/gu, " ").trim();
  return label || fallback;
}

function lineCommentConflict(entry, path, identity) {
  const header = `% CONFLICT from ${path} for ${identity.kind} key "${safeLabel(
    identity.key,
    "unknown",
  )}"`;
  const commentedEntry = entry.raw
    .split(/\r\n?|\n/u)
    .map((line) => `% ${line}`)
    .join("\n");
  return `${header}\n${commentedEntry}`;
}

function conflictDetails(identity, first, path) {
  const conflict = {
    key: identity.key,
    kind: identity.kind,
    firstPath: first.path,
    conflictingPath: path,
  };
  const warning = {
    code: "bibliography_conflict",
    message: `Conflicting ${identity.kind} key "${identity.key}" from ${path}; keeping definition from ${first.path}.`,
    path,
    key: identity.key,
    kind: identity.kind,
    firstPath: first.path,
  };
  return { conflict, warning };
}

export function mergeBibliographies(resources) {
  if (!resources.length) return emptyBibliographyResult();

  const active = new Map();
  const output = [];
  const conflicts = [];
  const warnings = [];
  let entryCount = 0;
  let identicalDuplicates = 0;

  for (const resource of resources) {
    const path = safeLabel(resource.path, "unknown.bib");
    const resourceOutput = [];

    for (const token of parseBibliography(String(resource.text ?? ""))) {
      if (token.kind === "text") {
        resourceOutput.push(token.raw);
        continue;
      }

      const identity = entryIdentity(token);
      if (!identity) {
        resourceOutput.push(token.raw);
        continue;
      }

      const mapKey = `${identity.kind}\0${identity.lookupKey}`;
      const canonical = canonicalEntry(token, identity);
      const first = active.get(mapKey);
      if (!first) {
        active.set(mapKey, { canonical, path });
        resourceOutput.push(token.raw);
        if (identity.kind === "citation") entryCount += 1;
      } else if (first.canonical === canonical) {
        identicalDuplicates += 1;
      } else {
        const details = conflictDetails(identity, first, path);
        conflicts.push(details.conflict);
        warnings.push(details.warning);
        resourceOutput.push(lineCommentConflict(token, path, identity));
      }
    }

    const mergedResource = resourceOutput.join("").trim();
    if (mergedResource) output.push(mergedResource);
  }

  if (!output.length) return emptyBibliographyResult();
  return {
    text: `${output.join("\n\n")}\n`,
    entryCount,
    identicalDuplicates,
    conflicts,
    warnings,
  };
}
