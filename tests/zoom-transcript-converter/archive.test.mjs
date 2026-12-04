import assert from "node:assert/strict";
import test from "node:test";
import { BlobReader, TextWriter, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";

import { buildBatchDownload } from "../../src/lib/zoom-transcript-converter/archive.mjs";

const DOCX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

test("one output remains a direct download", async () => {
  const output = { filename: "P1_cleaned.txt", blob: new Blob(["hello"]), format: "txt" };
  assert.equal(await buildBatchDownload([output]), output);
});

test("multiple outputs become a stable safe ZIP with uncompressed DOCX", async () => {
  const result = await buildBatchDownload([
    { filename: "bad/name.txt", blob: new Blob(["one"]), format: "txt" },
    { filename: "bad\\name.txt", blob: new Blob(["two"]), format: "txt" },
    { filename: "P3_cleaned.docx", blob: new Blob([DOCX_BYTES]), format: "docx" },
  ]);
  assert.equal(result.filename, "zoom-transcripts-cleaned.zip");
  const reader = new ZipReader(new BlobReader(result.blob));
  try {
    const entries = await reader.getEntries();
    assert.deepEqual(entries.map((entry) => entry.filename), ["bad name.txt", "bad name-2.txt", "P3_cleaned.docx"]);
    assert.equal(await entries[0].getData(new TextWriter()), "one");
    const bytes = await entries[2].getData(new Uint8ArrayWriter());
    assert.deepEqual([...bytes], [...DOCX_BYTES]);
  } finally {
    await reader.close();
  }
});

test("archive entry collision resolution also avoids an existing numeric suffix", async () => {
  const result = await buildBatchDownload([
    { filename: "P1_cleaned.txt", blob: new Blob(["one"]), format: "txt" },
    { filename: "P1_cleaned.txt", blob: new Blob(["two"]), format: "txt" },
    { filename: "P1_cleaned-2.txt", blob: new Blob(["three"]), format: "txt" },
  ]);
  const reader = new ZipReader(new BlobReader(result.blob));
  try {
    assert.deepEqual((await reader.getEntries()).map((entry) => entry.filename), [
      "P1_cleaned.txt",
      "P1_cleaned-2.txt",
      "P1_cleaned-2-2.txt",
    ]);
  } finally {
    await reader.close();
  }
});

test("archive observes cancellation before it adds the next item and closes the writer", async () => {
  const added = [];
  let closed = 0;
  const signal = { aborted: false };
  class Writer {
    async add(name) {
      added.push(name);
      signal.aborted = true;
    }
    async close() {
      closed += 1;
      return new Blob();
    }
  }
  await assert.rejects(() => buildBatchDownload([
    { filename: "one.txt", blob: new Blob(["one"]), format: "txt" },
    { filename: "two.txt", blob: new Blob(["two"]), format: "txt" },
  ], {
    signal,
    ZipWriter: Writer,
    BlobWriter: class { constructor() {} },
    TextReader: class { constructor() {} },
    BlobReader: class { constructor() {} },
  }), { name: "AbortError" });
  assert.deepEqual(added, ["one.txt"]);
  assert.equal(closed, 1);
});
