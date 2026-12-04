import { diagnostic } from "./constants.mjs";
import { normalizeArchivePath } from "./paths.mjs";

const SOURCE_FILE_PATTERN = /\.(?:tex|ltx)$/iu;
const BIBLIOGRAPHY_FILE_PATTERN = /\.bib$/iu;

function comparePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validArchive(archive) {
  return (
    archive &&
    archive.entries instanceof Map &&
    typeof archive.readBytes === "function"
  );
}

function normalizedRoot(archive, root) {
  let path;
  try {
    path = normalizeArchivePath(String(root ?? ""));
  } catch (error) {
    throw diagnostic("root_not_found", String(root ?? ""), { cause: error });
  }
  if (!path || !archive.entries.has(path)) {
    throw diagnostic("root_not_found", String(root ?? ""));
  }
  return path;
}

function isTextSource(path) {
  return SOURCE_FILE_PATTERN.test(path) || BIBLIOGRAPHY_FILE_PATTERN.test(path);
}

function progress(onProgress, phase, details = {}) {
  if (typeof onProgress === "function") {
    onProgress({ stage: "collection", phase, ...details });
  }
}

/**
 * Preserve the logical source tree from a validated source archive.
 *
 * Root selection is still performed before this function so the UI can tell
 * the user which document to compile in Overleaf, but no TeX source is
 * inlined or discarded. This intentionally includes independent draft and
 * appendix documents as editable project files.
 */
export async function packageEditableProject({
  archive,
  root,
  omitMedia = false,
  onProgress,
} = {}) {
  if (!validArchive(archive)) throw diagnostic("invalid_project_archive");
  const selectedRoot = normalizedRoot(archive, root);
  const allPaths = [...archive.entries.keys()].sort(comparePaths);
  const sourceFiles = allPaths.filter((path) => SOURCE_FILE_PATTERN.test(path));
  const bibliographyFiles = allPaths.filter((path) => BIBLIOGRAPHY_FILE_PATTERN.test(path));
  const skippedPaths = omitMedia
    ? allPaths.filter((path) => !isTextSource(path))
    : [];
  const includedPaths = omitMedia
    ? allPaths.filter(isTextSource)
    : allPaths;
  const attachmentFiles = includedPaths.filter((path) => !isTextSource(path));
  const files = new Map();

  progress(onProgress, "start", { root: selectedRoot, total: includedPaths.length });
  for (const path of includedPaths) {
    files.set(path, await archive.readBytes(path, { copy: false }));
    progress(onProgress, "file", { path });
  }
  progress(onProgress, "complete", { files: includedPaths.length });

  const warnings = skippedPaths.length
    ? [{
      code: "text_only_output",
      message: `${skippedPaths.length} support or media file${skippedPaths.length === 1 ? " was" : "s were"} left out of the text-only project ZIP. Add them back before compiling if the project references them.`,
      paths: skippedPaths,
    }]
    : [];

  return {
    files,
    summary: {
      attachmentsIncluded: attachmentFiles.length,
      attachmentsOmitted: skippedPaths.length,
      attachmentFiles,
      bibliographyFileCount: bibliographyFiles.length,
      bibliographyFiles,
      root: selectedRoot,
      sourceFileCount: sourceFiles.length,
      sourceFiles,
      totalFileCount: includedPaths.length,
    },
    warnings,
  };
}
