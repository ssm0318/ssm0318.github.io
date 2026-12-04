import assert from "node:assert/strict";
import test from "node:test";

import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js";

import { LIMITS } from "../../src/lib/latex-flattener/constants.mjs";
import {
  normalizeArchivePath,
  resolveArchivePath,
} from "../../src/lib/latex-flattener/paths.mjs";
import {
  readProjectArchive,
  writeEditableProjectArchive,
  writeOutputArchive,
} from "../../src/lib/latex-flattener/archive.mjs";

const encoder = new TextEncoder();

function entry(name, data = "", options = {}) {
  return { name, data, options };
}

async function makeZip(entries, writerOptions = {}) {
  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    level: 0,
    ...writerOptions,
  });

  for (const descriptor of entries) {
    const { name, data, options } = descriptor;
    const reader = options.directory
      ? undefined
      : typeof data === "string"
        ? new TextReader(data)
        : new Uint8ArrayReader(data);
    await writer.add(name, reader, options);
  }

  return writer.close();
}

function findSignature(bytes, signature, startOffset = 0) {
  for (let offset = startOffset; offset <= bytes.byteLength - 4; offset += 1) {
    if (
      bytes[offset] === signature[0] &&
      bytes[offset + 1] === signature[1] &&
      bytes[offset + 2] === signature[2] &&
      bytes[offset + 3] === signature[3]
    ) {
      return offset;
    }
  }
  throw new Error("ZIP signature not found in test fixture");
}

async function corruptCentralDirectoryEntry(blob, entryIndex) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const signature = [0x50, 0x4b, 0x01, 0x02];
  let offset = 0;

  for (let index = 0; index <= entryIndex; index += 1) {
    offset = findSignature(bytes, signature, offset);
    if (index < entryIndex) offset += signature.length;
  }

  bytes[offset] = 0;
  return new Blob([bytes], { type: "application/zip" });
}

async function patchCentralDirectorySizes(blob, { compressedSize, uncompressedSize }) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const offset = findSignature(bytes, [0x50, 0x4b, 0x01, 0x02]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (compressedSize !== undefined) view.setUint32(offset + 20, compressedSize, true);
  if (uncompressedSize !== undefined) view.setUint32(offset + 24, uncompressedSize, true);
  return new Blob([bytes], { type: "application/zip" });
}

async function corruptFirstEntryPayload(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const offset = findSignature(bytes, [0x50, 0x4b, 0x03, 0x04]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const filenameLength = view.getUint16(offset + 26, true);
  const extraLength = view.getUint16(offset + 28, true);
  bytes[offset + 30 + filenameLength + extraLength] ^= 0xff;
  return new Blob([bytes], { type: "application/zip" });
}

async function inspectZip(blob) {
  const reader = new ZipReader(new BlobReader(blob));
  const entries = await reader.getEntries();
  const inspected = [];
  for (const zipEntry of entries) {
    inspected.push({
      directory: zipEntry.directory,
      filename: zipEntry.filename,
      text: zipEntry.directory ? undefined : await zipEntry.getData(new TextWriter()),
    });
  }
  await reader.close();
  return inspected;
}

test("publishes the archive and inclusion safety limits", () => {
  assert.deepEqual(LIMITS, {
    compressedBytes: 100 * 1024 * 1024,
    uncompressedBytes: 250 * 1024 * 1024,
    expansionRatio: 200,
    entries: 2500,
    inclusionDepth: 100,
    inclusionOccurrences: 10_000,
    sourceTextCodeUnits: 4 * 1024 * 1024,
    expandedTextCodeUnits: 16 * 1024 * 1024,
  });
  assert.equal(Object.isFrozen(LIMITS), true);
});

test("normalizes archive separators and internal parent segments", () => {
  assert.equal(
    normalizeArchivePath("./paper\\sections\\..\\main.tex"),
    "paper/main.tex",
  );
  assert.equal(normalizeArchivePath("paper//./main.tex"), "paper/main.tex");
});

test("rejects archive paths that escape or name an absolute location", () => {
  for (const value of ["../../secret.tex", "/etc/passwd", "C:\\secret.tex", "bad\0name"]) {
    assert.throws(() => normalizeArchivePath(value), /unsafe_archive_path/);
  }
});

test("resolves a reference relative to its containing archive file", () => {
  assert.equal(
    resolveArchivePath("../images/plot.pdf", "chapters/intro.tex"),
    "images/plot.pdf",
  );
  assert.throws(
    () => resolveArchivePath("../../secret.tex", "chapters/intro.tex"),
    /unsafe_archive_path/,
  );
});

test("rejects traversal paths from archive metadata", async () => {
  const input = await makeZip([entry("../secret.tex", "not allowed")]);
  await assert.rejects(readProjectArchive(input), /unsafe_archive_path/);
});

test("removes packaging noise and one shared wrapper directory", async () => {
  const input = await makeZip([
    entry("paper/main.tex", "\\documentclass{article}"),
    entry("paper/chapters/intro.tex", "Introduction"),
    entry("paper/.DS_Store", "noise"),
    entry("__MACOSX/paper/._main.tex", "noise"),
  ]);

  const archive = await readProjectArchive(input);

  assert.equal(archive.projectRoot, "paper");
  assert.deepEqual([...archive.entries.keys()], ["main.tex", "chapters/intro.tex"]);
  assert.equal(await archive.readText("main.tex"), "\\documentclass{article}");
  assert.deepEqual(
    await archive.readBytes("chapters/intro.tex"),
    encoder.encode("Introduction"),
  );
});

test("does not extract entry bodies while reading archive metadata", async () => {
  const valid = await makeZip([entry("main.tex", "payload")]);
  const corrupted = await corruptFirstEntryPayload(valid);

  const archive = await readProjectArchive(corrupted);

  assert.equal(archive.entries.has("main.tex"), true);
  await assert.rejects(archive.readText("main.tex"));
});

test("keeps defensive byte copies by default while editable packagers can reuse cached bytes", async () => {
  const archive = await readProjectArchive(
    await makeZip([entry("main.tex", "content")]),
  );

  const defensive = await archive.readBytes("main.tex");
  const reusableOne = await archive.readBytes("main.tex", { copy: false });
  const reusableTwo = await archive.readBytes("main.tex", { copy: false });

  assert.notEqual(defensive, reusableOne);
  assert.equal(reusableOne, reusableTwo);
  defensive[0] = "X".charCodeAt(0);
  assert.equal(new TextDecoder().decode(reusableOne), "content");
});

test("reads a project archive from an externally backed range reader", async () => {
  const text = "range-backed\n".repeat(20_000);
  const input = await makeZip([entry("main.tex", text)]);
  const bytes = new Uint8Array(await input.arrayBuffer());
  const reads = [];
  const reader = {
    size: bytes.byteLength,
    async readUint8Array(offset, length) {
      reads.push({ length, offset });
      return bytes.slice(offset, offset + length);
    },
  };

  const archive = await readProjectArchive(reader);

  assert.equal(archive.entries.has("main.tex"), true);
  assert.equal(await archive.readText("main.tex"), text);
  assert.equal(reads.length > 0, true);
  assert.equal(reads.every(({ length }) => length < bytes.byteLength), true);
});

test("rejects archives over the entry limit before extraction", async () => {
  const entries = Array.from({ length: LIMITS.entries + 1 }, (_, index) =>
    entry(`files/${index}.txt`),
  );
  const input = await makeZip(entries);

  await assert.rejects(readProjectArchive(input), /archive_entry_limit/);
});

test("rejects on yielded entry 2,501 without collecting later entries", async () => {
  const entries = Array.from({ length: LIMITS.entries + 2 }, (_, index) =>
    entry(`files/${index}.txt`),
  );
  const input = await makeZip(entries);
  const poisonedAfterLimit = await corruptCentralDirectoryEntry(
    input,
    LIMITS.entries + 1,
  );

  await assert.rejects(readProjectArchive(poisonedAfterLimit), (error) => {
    assert.equal(error.code, "archive_entry_limit");
    assert.match(error.message, /2501 entries/);
    return true;
  });
});

test("rejects declared uncompressed content over the size limit", async () => {
  const input = await makeZip([entry("main.tex", "x")]);
  const oversized = await patchCentralDirectorySizes(input, {
    uncompressedSize: LIMITS.uncompressedBytes + 1,
  });

  await assert.rejects(readProjectArchive(oversized), /archive_uncompressed_limit/);
});

test("rejects a declared per-entry expansion ratio over the limit", async () => {
  const input = await makeZip([entry("main.tex", "x")]);
  const oversized = await patchCentralDirectorySizes(input, {
    compressedSize: 1,
    uncompressedSize: LIMITS.expansionRatio + 1,
  });

  await assert.rejects(readProjectArchive(oversized), /archive_expansion_ratio/);
});

test("rejects encrypted entries from metadata", async () => {
  const input = await makeZip([
    entry("main.tex", "secret", { password: "test-password" }),
  ]);

  await assert.rejects(readProjectArchive(input), /encrypted_archive_entry/);
});

test("rejects a raw Unix symbolic-link type with zero permission bits", async () => {
  const input = await makeZip([
    entry("main.tex", "target", {
      externalFileAttributes: 0o120000 * 2 ** 16,
    }),
  ]);

  await assert.rejects(readProjectArchive(input), /unsafe_archive_entry_type/);
});

test("rejects a raw Unix character-device type with zero permission bits", async () => {
  const input = await makeZip([
    entry("main.tex", "device", {
      externalFileAttributes: 0o020000 * 2 ** 16,
    }),
  ]);

  await assert.rejects(readProjectArchive(input), /unsafe_archive_entry_type/);
});

test("rejects duplicate logical paths after normalization", async () => {
  const input = await makeZip([
    entry("paper/sections/../main.tex", "one"),
    entry("paper/main.tex", "two"),
  ]);

  await assert.rejects(readProjectArchive(input), /duplicate_archive_path/);
});

test("rejects a file path that is also an ancestor of another archive file", async () => {
  const input = await makeZip([
    entry("a", "not a directory"),
    entry("a/main.tex", "\\documentclass{article}"),
  ]);

  await assert.rejects(readProjectArchive(input), /archive_path_conflict/);
});

test("rejects files whose paths collide on case-insensitive filesystems", async () => {
  const input = await makeZip([
    entry("Main.tex", "first"),
    entry("main.tex", "second"),
  ]);

  await assert.rejects(readProjectArchive(input), /casefold_archive_path_collision/);
});

test("reports reads of paths that are not present", async () => {
  const archive = await readProjectArchive(
    await makeZip([entry("main.tex", "content")]),
  );

  await assert.rejects(archive.readText("missing.tex"), /archive_entry_not_found/);
});

test("writes an editable project beneath one safe titled folder", async () => {
  const output = await writeEditableProjectArchive({
    files: new Map([
      ["main.tex", encoder.encode("\\documentclass{article}")],
      ["sections/methods.tex", encoder.encode("Methods")],
      ["references/local.bib", encoder.encode("@article{one,}")],
      ["figures/plot.pdf", encoder.encode("PDF")],
    ]),
  }, { folderName: "Review-copy-2" });

  assert.deepEqual(
    await inspectZip(output),
    [
      { directory: true, filename: "Review-copy-2/", text: undefined },
      { directory: false, filename: "Review-copy-2/figures/plot.pdf", text: "PDF" },
      { directory: false, filename: "Review-copy-2/main.tex", text: "\\documentclass{article}" },
      { directory: false, filename: "Review-copy-2/references/local.bib", text: "@article{one,}" },
      { directory: false, filename: "Review-copy-2/sections/methods.tex", text: "Methods" },
    ],
  );
});

test("rejects unsafe editable project folder and file paths", async () => {
  await assert.rejects(
    writeEditableProjectArchive({
      files: new Map([["main.tex", encoder.encode("main")]]),
    }, { folderName: "../unsafe" }),
    /unsafe_output_path/,
  );
  await assert.rejects(
    writeEditableProjectArchive({
      files: new Map([["../main.tex", encoder.encode("main")]]),
    }, { folderName: "paper" }),
    /unsafe_output_path/,
  );
});

test("writes the exact output contract including an empty attachments directory", async () => {
  const output = await writeOutputArchive({
    mainTex: "\\documentclass{article}",
    referencesBib: "% No bibliography entries.\n",
    attachments: new Map(),
  });

  assert.equal(output.type, "application/zip");
  assert.deepEqual(await inspectZip(output), [
    {
      directory: false,
      filename: "main.tex",
      text: "\\documentclass{article}",
    },
    {
      directory: false,
      filename: "references.bib",
      text: "% No bibliography entries.\n",
    },
    { directory: true, filename: "attachments/", text: undefined },
  ]);
});

test("writes flat attachment bytes below the attachments directory", async () => {
  const output = await writeOutputArchive({
    mainTex: "main",
    referencesBib: "bib",
    attachments: new Map([
      ["attachments/figure.png", encoder.encode("PNG")],
    ]),
  });

  const inspected = await inspectZip(output);
  assert.deepEqual(
    inspected.map(({ filename }) => filename),
    ["main.tex", "references.bib", "attachments/", "attachments/figure.png"],
  );
  assert.equal(inspected.at(-1).text, "PNG");
});

test("rejects attachment output paths outside the flat attachments directory", async () => {
  await assert.rejects(
    writeOutputArchive({
      mainTex: "main",
      referencesBib: "bib",
      attachments: new Map([["../secret.tex", encoder.encode("no")]]),
    }),
    /unsafe_output_path/,
  );
});

test("rejects TeX and bibliography attachment suffixes case-insensitively", async () => {
  for (const filename of [
    "appendix.tex",
    "appendix.TEX",
    "appendix.ltx",
    "appendix.LTX",
    "sources.bib",
    "sources.BIB",
  ]) {
    await assert.rejects(
      writeOutputArchive({
        mainTex: "main",
        referencesBib: "bib",
        attachments: new Map([
          [`attachments/${filename}`, encoder.encode("source")],
        ]),
      }),
      /unsafe_output_path/,
      filename,
    );
  }
});
