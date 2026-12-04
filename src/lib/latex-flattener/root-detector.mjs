import {
  ensureSourceEntryTextSize,
  ensureSourceTextSize,
} from "./constants.mjs";
import { normalizeArchivePath, resolveArchivePath } from "./paths.mjs";
import { scanLatex } from "./tex-scanner.mjs";

const SOURCE_COMMANDS = new Set([
  "input",
  "include",
  "subfile",
  "import",
  "subimport",
]);

function result(status, root, reason, candidates = []) {
  return { status, root, reason, candidates };
}

function isSourcePath(path) {
  return /\.(?:tex|ltx)$/i.test(path);
}

function isDocumentCandidate(tokens) {
  return (
    tokens.some((token) => token.name === "documentclass") &&
    tokens.some(
      (token) => token.name === "begin" && token.required[0].trim() === "document",
    )
  );
}

function isStaticReference(reference) {
  return (
    typeof reference === "string" &&
    reference.trim() !== "" &&
    !/[\\{}#$]/.test(reference)
  );
}

function extensionVariants(reference) {
  return /\.[^/]+$/.test(reference)
    ? [reference]
    : [`${reference}.tex`, `${reference}.ltx`];
}

function safePath(operation) {
  try {
    return operation();
  } catch {
    return null;
  }
}

function resolveReference(reference, owner, entries) {
  if (!isStaticReference(reference)) return null;

  const trimmed = reference.trim();
  const bases = [
    safePath(() => normalizeArchivePath(trimmed)),
    safePath(() => resolveArchivePath(trimmed, owner)),
  ];

  for (const base of bases) {
    if (!base) continue;
    for (const path of extensionVariants(base)) {
      if (entries.has(path)) return path;
    }
  }

  return null;
}

function tokenReferences(token) {
  if (token.name === "import" || token.name === "subimport") {
    const directory = token.required[0].trim();
    const separator = !directory || directory.endsWith("/") ? "" : "/";
    return [`${directory}${separator}${token.required[1]}`];
  }
  return [token.required[0]];
}

function referencedCandidates(scannedCandidates, entries) {
  const candidates = new Set(scannedCandidates.map(({ path }) => path));
  const referenced = new Set();

  for (const { path: owner, tokens } of scannedCandidates) {
    for (const token of tokens) {
      if (!SOURCE_COMMANDS.has(token.name)) continue;
      for (const reference of tokenReferences(token)) {
        const resolved = resolveReference(reference, owner, entries);
        if (resolved !== owner && candidates.has(resolved)) referenced.add(resolved);
      }
    }
  }

  return referenced;
}

function pathDepth(path) {
  return path.split("/").length - 1;
}

async function detectCandidates(archive) {
  const sourcePaths = [...archive.entries.keys()].filter(isSourcePath).sort();
  const scanned = [];
  for (const path of sourcePaths) {
    ensureSourceEntryTextSize(archive.entries.get(path), path);
    const text = await archive.readText(path);
    ensureSourceTextSize(text, path);
    scanned.push({ path, tokens: scanLatex(text) });
  }
  const candidates = scanned.filter(({ tokens }) => isDocumentCandidate(tokens));

  if (!candidates.length) return result("error", null, "not-found");

  const referenced = referencedCandidates(candidates, archive.entries);
  const unreferenced = candidates.filter(({ path }) => !referenced.has(path));
  const preferred = unreferenced.length ? unreferenced : candidates;
  const shallowestDepth = Math.min(...preferred.map(({ path }) => pathDepth(path)));
  const roots = preferred
    .map(({ path }) => path)
    .filter((path) => pathDepth(path) === shallowestDepth)
    .sort();

  if (roots.length === 1) return result("selected", roots[0], "detected");
  return result("choice", null, "ambiguous", roots);
}

export async function detectRootDocument(archive, configuredRoot) {
  if (configuredRoot && archive.entries.has(configuredRoot)) {
    return result("selected", configuredRoot, "configured");
  }
  if (archive.entries.has("main.tex")) {
    return result("selected", "main.tex", "main.tex");
  }
  return detectCandidates(archive);
}
