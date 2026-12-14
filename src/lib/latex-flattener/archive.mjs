import {
  BlobReader,
  BlobWriter,
  Reader,
  TextReader,
  Uint8ArrayReader,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js";

import {
  LIMITS,
  LatexFlattenerDiagnostic,
  diagnostic,
} from "./constants.mjs";
import { normalizeArchivePath } from "./paths.mjs";

const UNIX_TYPE_MASK = 0o170000;
const UNIX_REGULAR_FILE = 0o100000;
const UNIX_DIRECTORY = 0o040000;

class ExternalArchiveReader extends Reader {
  constructor(source) {
    super();
    this.source = source;
    this.size = source.size;
  }

  readUint8Array(offset, length, diskNumber) {
    return this.source.readUint8Array(offset, length, diskNumber);
  }
}

function archiveInput(input) {
  if (input instanceof Blob) {
    return { reader: new BlobReader(input), size: input.size };
  }
  if (input instanceof ArrayBuffer) {
    const bytes = new Uint8Array(input);
    return { reader: new Uint8ArrayReader(bytes), size: bytes.byteLength };
  }
  if (ArrayBuffer.isView(input)) {
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return { reader: new Uint8ArrayReader(bytes), size: bytes.byteLength };
  }
  if (
    input &&
    typeof input === "object" &&
    Number.isSafeInteger(input.size) &&
    input.size >= 0 &&
    typeof input.readUint8Array === "function"
  ) {
    return { reader: new ExternalArchiveReader(input), size: input.size };
  }
  throw diagnostic(
    "invalid_archive_input",
    "expected Blob, ArrayBuffer, typed array, or ZIP reader",
  );
}

function isPackagingNoise(path) {
  const parts = path.split("/");
  return parts.includes("__MACOSX") || parts.at(-1) === ".DS_Store";
}

function validateEntryType(entry) {
  if (entry.encrypted) {
    throw diagnostic("encrypted_archive_entry", entry.filename);
  }

  const unixMode = entry.externalFileAttributes >>> 16;

  const type = unixMode & UNIX_TYPE_MASK;
  const allowedType =
    type === 0 ||
    (entry.directory ? type === UNIX_DIRECTORY : type === UNIX_REGULAR_FILE);
  if (!allowedType) {
    throw diagnostic("unsafe_archive_entry_type", entry.filename);
  }
}

function validateEntrySizes(entry, totals) {
  const { compressedSize, uncompressedSize } = entry;
  if (
    !Number.isSafeInteger(compressedSize) ||
    compressedSize < 0 ||
    !Number.isSafeInteger(uncompressedSize) ||
    uncompressedSize < 0
  ) {
    throw diagnostic("invalid_archive_metadata", entry.filename);
  }

  if (uncompressedSize > LIMITS.uncompressedBytes) {
    throw diagnostic("archive_uncompressed_limit", entry.filename);
  }
  if (
    uncompressedSize > 0 &&
    (compressedSize === 0 || uncompressedSize > compressedSize * LIMITS.expansionRatio)
  ) {
    throw diagnostic("archive_expansion_ratio", entry.filename);
  }

  totals.compressed += compressedSize;
  totals.uncompressed += uncompressedSize;

  if (totals.compressed > LIMITS.compressedBytes) {
    throw diagnostic("archive_compressed_limit", entry.filename);
  }
  if (totals.uncompressed > LIMITS.uncompressedBytes) {
    throw diagnostic("archive_uncompressed_limit", entry.filename);
  }
}

function sharedWrapper(paths) {
  if (!paths.length || paths.some((path) => !path.includes("/"))) return "";
  const wrapper = paths[0].split("/", 1)[0];
  return paths.every((path) => path.startsWith(`${wrapper}/`)) ? wrapper : "";
}

function safeMetadata(path, entry) {
  return Object.freeze({
    path,
    compressedSize: entry.compressedSize,
    uncompressedSize: entry.uncompressedSize,
  });
}

function archivePathKey(path) {
  return path.normalize("NFC").toLocaleLowerCase("en-US");
}

function validateArchiveNamespace(entries) {
  const entriesByKey = new Map();
  const filesByKey = new Map();

  for (const candidate of entries) {
    const key = archivePathKey(candidate.path);
    const previous = entriesByKey.get(key);
    if (previous) {
      if (!previous.entry.directory || !candidate.entry.directory) {
        const code = previous.path === candidate.path
          ? "duplicate_archive_path"
          : "casefold_archive_path_collision";
        throw diagnostic(code, `${previous.path} and ${candidate.path}`);
      }
    } else {
      entriesByKey.set(key, candidate);
    }

    if (!candidate.entry.directory) filesByKey.set(key, candidate);
  }

  for (const candidate of entries) {
    if (candidate.entry.directory) continue;
    const parts = archivePathKey(candidate.path).split("/");
    let ancestor = "";
    for (let index = 0; index < parts.length - 1; index += 1) {
      ancestor = ancestor ? `${ancestor}/${parts[index]}` : parts[index];
      const file = filesByKey.get(ancestor);
      if (file && file !== candidate) {
        throw diagnostic("archive_path_conflict", `${file.path} and ${candidate.path}`);
      }
    }
  }
}

function copyChunks(chunks, byteLength) {
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readProjectArchive(input) {
  const { reader, size } = archiveInput(input);
  if (size > LIMITS.compressedBytes) {
    throw diagnostic("archive_compressed_limit", `${size} bytes`);
  }

  const zipReader = new ZipReader(reader, {
    checkAmbiguity: true,
    strictness: "strict",
    useWebWorkers: false,
  });

  const rawEntries = [];
  try {
    let entryCount = 0;
    for await (const entry of zipReader.getEntriesGenerator({
      checkAmbiguity: true,
    })) {
      entryCount += 1;
      if (entryCount > LIMITS.entries) {
        throw diagnostic("archive_entry_limit", `${entryCount} entries`);
      }
      rawEntries.push(entry);
    }
  } catch (error) {
    if (error instanceof LatexFlattenerDiagnostic) throw error;
    throw diagnostic("invalid_project_archive", error.message, { cause: error });
  }

  const totals = { compressed: 0, uncompressed: 0 };
  const archiveEntries = [];
  const normalizedEntries = [];
  const seenPaths = new Set();

  for (const entry of rawEntries) {
    const path = normalizeArchivePath(entry.filename);
    validateEntryType(entry);
    validateEntrySizes(entry, totals);

    archiveEntries.push({ entry, path });

    if (entry.directory || isPackagingNoise(path)) continue;
    if (!path) throw diagnostic("unsafe_archive_path", entry.filename);
    if (seenPaths.has(path)) throw diagnostic("duplicate_archive_path", path);

    seenPaths.add(path);
    normalizedEntries.push({ entry, path });
  }

  validateArchiveNamespace(archiveEntries);

  if (
    totals.uncompressed > 0 &&
    (totals.compressed === 0 ||
      totals.uncompressed > totals.compressed * LIMITS.expansionRatio)
  ) {
    throw diagnostic("archive_expansion_ratio", "declared archive total");
  }

  const projectRoot = sharedWrapper(normalizedEntries.map(({ path }) => path));
  const entries = new Map();
  const sourceEntries = new Map();

  for (const { entry, path } of normalizedEntries) {
    const logicalPath = projectRoot ? path.slice(projectRoot.length + 1) : path;
    if (entries.has(logicalPath)) {
      throw diagnostic("duplicate_archive_path", logicalPath);
    }
    entries.set(logicalPath, safeMetadata(logicalPath, entry));
    sourceEntries.set(logicalPath, entry);
  }

  const extracted = new Map();
  let totalExtractedBytes = 0;

  async function extract(path) {
    const normalizedPath = normalizeArchivePath(path);
    const entry = sourceEntries.get(normalizedPath);
    if (!entry) throw diagnostic("archive_entry_not_found", normalizedPath || path);

    if (!extracted.has(normalizedPath)) {
      extracted.set(
        normalizedPath,
        (async () => {
          const chunks = [];
          let byteLength = 0;
          const writable = new WritableStream({
            write(value) {
              const chunk =
                value instanceof Uint8Array
                  ? value
                  : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
              byteLength += chunk.byteLength;
              if (
                byteLength > entry.uncompressedSize ||
                totalExtractedBytes + byteLength > LIMITS.uncompressedBytes
              ) {
                throw diagnostic("archive_extracted_size_limit", normalizedPath);
              }
              chunks.push(chunk.slice());
            },
          });

          try {
            await entry.getData(writable, {
              checkAmbiguity: true,
              checkOverlappingEntry: true,
              checkSignature: true,
              useWebWorkers: false,
            });
          } catch (error) {
            if (error instanceof LatexFlattenerDiagnostic) throw error;
            throw diagnostic("archive_extraction_error", `${normalizedPath}: ${error.message}`, {
              cause: error,
            });
          }

          if (byteLength !== entry.uncompressedSize) {
            throw diagnostic(
              "archive_size_mismatch",
              `${normalizedPath}: declared ${entry.uncompressedSize}, read ${byteLength}`,
            );
          }

          totalExtractedBytes += byteLength;
          return copyChunks(chunks, byteLength);
        })(),
      );
    }

    return extracted.get(normalizedPath);
  }

  return Object.freeze({
    entries,
    projectRoot,
    async readBytes(path, options = {}) {
      const bytes = await extract(path);
      // The normal reader contract is defensive: a caller cannot mutate a
      // cached extracted entry. Source-preserving ZIP packagers may opt in to
      // reuse the immutable cached buffer while they hand it directly to the
      // ZIP writer, avoiding a second project-sized allocation.
      return options?.copy === false ? bytes : bytes.slice();
    },
    async readText(path) {
      return new TextDecoder().decode(await extract(path));
    },
  });
}

function outputAttachment(path, bytes) {
  let normalizedPath;
  try {
    normalizedPath = normalizeArchivePath(path);
  } catch (error) {
    throw diagnostic("unsafe_output_path", path, { cause: error });
  }

  const prefix = "attachments/";
  const basename = normalizedPath.startsWith(prefix)
    ? normalizedPath.slice(prefix.length)
    : "";
  if (
    !basename ||
    basename.includes("/") ||
    /\.(?:tex|ltx|bib)$/i.test(basename)
  ) {
    throw diagnostic("unsafe_output_path", path);
  }
  if (!(bytes instanceof Uint8Array)) {
    throw diagnostic("invalid_output_attachment", normalizedPath);
  }
  return { bytes, path: `${prefix}${basename}` };
}

function editableProjectFolder(value) {
  const folderName = String(value ?? "");
  if (!/^[A-Za-z\d][A-Za-z\d._-]*$/u.test(folderName)) {
    throw diagnostic("unsafe_output_path", folderName || String(value ?? ""));
  }
  return folderName;
}

function editableProjectFile(path, bytes) {
  let normalizedPath;
  try {
    normalizedPath = normalizeArchivePath(path);
  } catch (error) {
    throw diagnostic("unsafe_output_path", String(path), { cause: error });
  }
  if (!normalizedPath || !(bytes instanceof Uint8Array)) {
    throw diagnostic("unsafe_output_path", String(path));
  }
  return { bytes, path: normalizedPath };
}

/**
 * Write either export layout under one named project folder.
 *
 * Unlike writeOutputArchive(), this intentionally permits nested TeX and
 * BibTeX paths. Every project file sits below one safe root directory so the
 * downloaded ZIP expands into a named project folder rather than loose files.
 */
export async function writeEditableProjectArchive(result, { folderName, includeAttachmentsDirectory = false, atRoot = false } = {}) {
  if (!result || !(result.files instanceof Map)) {
    throw diagnostic("invalid_output_result");
  }

  const prefix = atRoot ? "" : `${editableProjectFolder(folderName)}/`;
  const files = [...result.files].map(([path, bytes]) =>
    editableProjectFile(path, bytes),
  );
  files.sort((left, right) => left.path.localeCompare(right.path));
  for (let index = 1; index < files.length; index += 1) {
    if (files[index - 1].path === files[index].path) {
      throw diagnostic("duplicate_output_path", files[index].path);
    }
  }

  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    useWebWorkers: false,
  });
  if (prefix) await writer.add(prefix, undefined, { directory: true });
  if (includeAttachmentsDirectory) {
    await writer.add(`${prefix}attachments/`, undefined, { directory: true });
  }
  for (const file of files) {
    await writer.add(
      prefix + file.path,
      new Uint8ArrayReader(file.bytes),
    );
  }
  return writer.close();
}

export async function writeOutputArchive(result) {
  if (
    !result ||
    typeof result.mainTex !== "string" ||
    typeof result.referencesBib !== "string" ||
    !(result.attachments instanceof Map)
  ) {
    throw diagnostic("invalid_output_result");
  }

  const attachments = [...result.attachments].map(([path, bytes]) =>
    outputAttachment(path, bytes),
  );
  attachments.sort((left, right) => left.path.localeCompare(right.path));
  for (let index = 1; index < attachments.length; index += 1) {
    if (attachments[index - 1].path === attachments[index].path) {
      throw diagnostic("duplicate_output_path", attachments[index].path);
    }
  }

  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    useWebWorkers: false,
  });
  await writer.add("main.tex", new TextReader(result.mainTex));
  await writer.add("references.bib", new TextReader(result.referencesBib));
  await writer.add("attachments/", undefined, { directory: true });
  for (const attachment of attachments) {
    await writer.add(attachment.path, new Uint8ArrayReader(attachment.bytes));
  }
  return writer.close();
}
