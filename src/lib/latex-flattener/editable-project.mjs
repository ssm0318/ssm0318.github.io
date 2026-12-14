import { diagnostic } from "./constants.mjs";
import { normalizeArchivePath } from "./paths.mjs";

const SOURCE_FILE_PATTERN = /\.(?:tex|ltx)$/iu;
const BIBLIOGRAPHY_FILE_PATTERN = /\.bib$/iu;
const MEDIA_FILE_PATTERN = /\.(?:pdf|eps|ps|svg|png|jpe?g|gif|webp|tiff?|bmp|heic|avif|mp[34]|m4[av]|wav|aac|flac|ogg|mov|avi|mkv|webm)$/iu;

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
  omitMediaPaths,
  mainFilename,
  onProgress,
} = {}) {
  if (!validArchive(archive)) throw diagnostic("invalid_project_archive");
  const selectedRoot = normalizedRoot(archive, root);
  const allPaths = [...archive.entries.keys()].sort(comparePaths);
  const skip = (path) => omitMedia && (MEDIA_FILE_PATTERN.test(path) || omitMediaPaths?.has(path));
  const skippedPaths = allPaths.filter(skip);
  const includedPaths = allPaths.filter((path) => !skip(path));
  const files = new Map();

  progress(onProgress, "start", { root: selectedRoot, total: includedPaths.length });
  for (const path of includedPaths) {
    files.set(path, await archive.readBytes(path, { copy: false }));
    progress(onProgress, "file", { path });
  }
  progress(onProgress, "complete", { files: includedPaths.length });

  const warnings = [];
  if (skippedPaths.length) {
    warnings.push({
      code: "media_omitted",
      message: `${skippedPaths.length} media file${skippedPaths.length === 1 ? " was" : "s were"} left out. Add missing media back before compiling if the project references it.`,
      paths: skippedPaths,
    });
  }
  let outputRoot = selectedRoot;
  if (mainFilename && mainFilename !== selectedRoot.split("/").at(-1)) {
    const requested = selectedRoot.slice(0, selectedRoot.lastIndexOf("/") + 1) + mainFilename;
    const caseFolded = requested.toLowerCase();
    if (includedPaths.some((path) => path !== selectedRoot &&
      (path.toLowerCase() === caseFolded || path.toLowerCase().startsWith(caseFolded + "/")))) {
      warnings.push({
        code: "main_name_conflict",
        message: `Kept ${selectedRoot} because ${requested} would overwrite an existing file or folder.`,
      });
    } else {
      files.set(requested, files.get(selectedRoot));
      files.delete(selectedRoot);
      outputRoot = requested;
    }
  }
  const outputPaths = [...files.keys()].sort(comparePaths);
  const sourceFiles = outputPaths.filter((path) => SOURCE_FILE_PATTERN.test(path));
  const bibliographyFiles = outputPaths.filter((path) => BIBLIOGRAPHY_FILE_PATTERN.test(path));
  const attachmentFiles = outputPaths.filter((path) => !isTextSource(path));

  return {
    files,
    summary: {
      attachmentsIncluded: attachmentFiles.length,
      attachmentsOmitted: skippedPaths.length,
      omittedFiles: skippedPaths,
      attachmentFiles,
      bibliographyFileCount: bibliographyFiles.length,
      bibliographyFiles,
      root: outputRoot,
      sourceFileCount: sourceFiles.length,
      sourceFiles,
      totalFileCount: includedPaths.length,
    },
    warnings,
  };
}
