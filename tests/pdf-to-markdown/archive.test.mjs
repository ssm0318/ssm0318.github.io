import assert from "node:assert/strict";
import test from "node:test";
import { BlobReader, TextWriter, ZipReader } from "@zip.js/zip.js";

import { buildPdfBatchDownload } from "../../src/lib/pdf-to-markdown/archive.mjs";

async function zipEntries(blob) {
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const entries = await reader.getEntries();
    return Promise.all(entries.map(async (entry) => [
      entry.filename,
      await entry.getData(new TextWriter()),
    ]));
  } finally {
    await reader.close();
  }
}

test("one edited output remains a direct Markdown download", async () => {
  const result = await buildPdfBatchDownload([
    { filename: "paper.md", markdown: "latest edit\n" },
  ]);
  assert.equal(result.filename, "paper.md");
  assert.equal(result.format, "markdown");
  assert.equal(result.blob.type, "text/markdown;charset=utf-8");
  assert.equal(await result.blob.text(), "latest edit\n");
  assert.ok(Object.isFrozen(result));
});

test("multiple edited outputs become an ordered collision-safe ZIP", async () => {
  const result = await buildPdfBatchDownload([
    { filename: "paper.md", markdown: "one" },
    { filename: "PAPER.md", markdown: "two" },
    { filename: "paper-2.md", markdown: "three" },
  ]);
  assert.equal(result.filename, "pdfs-to-markdown.zip");
  assert.equal(result.format, "zip");
  assert.deepEqual(await zipEntries(result.blob), [
    ["paper.md", "one"],
    ["PAPER-2.md", "two"],
    ["paper-2-2.md", "three"],
  ]);
});

test("archive entry names replace unsafe characters and gain a Markdown extension", async () => {
  const result = await buildPdfBatchDownload([
    { filename: "notes/first\u0000. ", markdown: "one" },
    { filename: "second\\draft", markdown: "two" },
  ]);
  assert.deepEqual(await zipEntries(result.blob), [
    ["notes first.md", "one"],
    ["second draft.md", "two"],
  ]);
});

test("an empty output list has no download and does not load ZIP support", async () => {
  let loads = 0;
  const result = await buildPdfBatchDownload([], {
    loadZip: async () => {
      loads += 1;
      return {};
    },
  });
  assert.equal(result, null);
  assert.equal(loads, 0);
});

test("archive observes cancellation before lazy ZIP support is loaded", async () => {
  const controller = new AbortController();
  controller.abort();
  let loads = 0;

  await assert.rejects(() => buildPdfBatchDownload([
    { filename: "one.md", markdown: "one" },
    { filename: "two.md", markdown: "two" },
  ], {
    signal: controller.signal,
    loadZip: async () => {
      loads += 1;
      return {};
    },
  }), { name: "AbortError" });

  assert.equal(loads, 0);
});

test("archive observes cancellation after lazy ZIP support loads before writer creation", async () => {
  const controller = new AbortController();
  let writerConstructions = 0;
  class Writer {
    constructor() {
      writerConstructions += 1;
    }
  }

  await assert.rejects(() => buildPdfBatchDownload([
    { filename: "one.md", markdown: "one" },
    { filename: "two.md", markdown: "two" },
  ], {
    signal: controller.signal,
    loadZip: async () => {
      controller.abort();
      return {
        ZipWriter: Writer,
        BlobWriter: class {},
        TextReader: class {},
      };
    },
  }), { name: "AbortError" });

  assert.equal(writerConstructions, 0);
});

test("archive passes the same AbortSignal to an entry and closes once on mid-entry abort", async () => {
  const controller = new AbortController();
  let receivedSignal;
  let closed = 0;
  class Writer {
    async add(_name, _reader, options) {
      receivedSignal = options?.signal;
      if (!receivedSignal) throw new TypeError("entry signal is required");
      const pending = new Promise((_, reject) => {
        receivedSignal.addEventListener("abort", () => {
          reject(new DOMException("cancelled", "AbortError"));
        }, { once: true });
      });
      controller.abort();
      return pending;
    }
    async close() {
      closed += 1;
      return new Blob();
    }
  }

  await assert.rejects(() => buildPdfBatchDownload([
    { filename: "one.md", markdown: "one" },
    { filename: "two.md", markdown: "two" },
  ], {
    signal: controller.signal,
    ZipWriter: Writer,
    BlobWriter: class {},
    TextReader: class {},
  }), { name: "AbortError" });

  assert.equal(receivedSignal, controller.signal);
  assert.equal(closed, 1);
});

test("archive observes cancellation before the next entry and closes the writer", async () => {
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

  await assert.rejects(() => buildPdfBatchDownload([
    { filename: "one.md", markdown: "one" },
    { filename: "two.md", markdown: "two" },
  ], {
    signal,
    ZipWriter: Writer,
    BlobWriter: class { constructor() {} },
    TextReader: class { constructor() {} },
  }), { name: "AbortError" });
  assert.deepEqual(added, ["one.md"]);
  assert.equal(closed, 1);
});

test("archive observes cancellation before close and closes the writer", async () => {
  const added = [];
  const receivedSignals = [];
  let closed = 0;
  const controller = new AbortController();
  class Writer {
    async add(name, _reader, options) {
      added.push(name);
      receivedSignals.push(options?.signal);
      if (added.length === 2) controller.abort();
    }
    async close() {
      closed += 1;
      return new Blob();
    }
  }

  await assert.rejects(() => buildPdfBatchDownload([
    { filename: "one.md", markdown: "one" },
    { filename: "two.md", markdown: "two" },
  ], {
    signal: controller.signal,
    ZipWriter: Writer,
    BlobWriter: class { constructor() {} },
    TextReader: class { constructor() {} },
  }), { name: "AbortError" });
  assert.deepEqual(added, ["one.md", "two.md"]);
  assert.deepEqual(receivedSignals, [controller.signal, controller.signal]);
  assert.equal(closed, 1);
});

test("archive closes its writer when adding an entry fails", async () => {
  let closed = 0;
  class Writer {
    async add() {
      throw new Error("add failed");
    }
    async close() {
      closed += 1;
      return new Blob();
    }
  }

  await assert.rejects(() => buildPdfBatchDownload([
    { filename: "one.md", markdown: "one" },
    { filename: "two.md", markdown: "two" },
  ], {
    ZipWriter: Writer,
    BlobWriter: class { constructor() {} },
    TextReader: class { constructor() {} },
  }), /add failed/u);
  assert.equal(closed, 1);
});
