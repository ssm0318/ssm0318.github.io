import assert from "node:assert/strict";
import test from "node:test";

import { PDF_TO_MARKDOWN_LIMITS } from "../../src/lib/pdf-to-markdown/constants.mjs";
import { PdfToMarkdownError } from "../../src/lib/pdf-to-markdown/diagnostic.mjs";
import {
  convertPdfBatch,
  convertPdfFile,
  validatePdfBatch,
} from "../../src/lib/pdf-to-markdown/converter.mjs";

function namedPdf(name, contents = "%PDF-1.7\nbody") {
  return Object.assign(new Blob([contents], { type: "application/pdf" }), { name });
}

function sizedPdf(name, size) {
  return {
    name,
    size,
    async arrayBuffer() {
      throw new Error("The batch envelope should reject before reading this file.");
    },
  };
}

function formatted(markdown = "body\n") {
  return {
    markdown,
    summary: { pages: 1, words: 1, headings: 0, listItems: 0, tables: 0, pagesWithoutText: 0 },
    warnings: [],
  };
}

function pipeline(overrides = {}) {
  return {
    validatePdfBlob: async (file) => ({ size: file.size }),
    loadPdfJs: async () => ({ getDocument() {} }),
    extractPdfDocument: async () => ({ pageCount: 1, pages: [] }),
    formatPdfAsMarkdown: () => formatted(),
    markdownFilename: (name) => `${String(name).replace(/\.pdf$/iu, "")}.md`,
    ...overrides,
  };
}

function hasCode(code) {
  return (error) => error instanceof PdfToMarkdownError && error.code === code;
}

test("batch processing is sequential, loads PDF.js once, and preserves duplicate inputs", async () => {
  const duplicate = namedPdf("paper.pdf");
  const active = [];
  let loads = 0;
  const result = await convertPdfBatch([duplicate, duplicate], {
    validatePdfBlob: async () => ({ size: duplicate.size }),
    loadPdfJs: async () => (loads += 1, { getDocument() {} }),
    extractPdfDocument: async (_bytes, { onProgress }) => {
      active.push("start");
      assert.equal(active.length, 1);
      onProgress(1, 1);
      active.pop();
      return { pageCount: 1, pages: [] };
    },
    formatPdfAsMarkdown: () => ({
      markdown: "body\n",
      summary: { pages: 1, words: 1, headings: 0, listItems: 0, tables: 0, pagesWithoutText: 0 },
      warnings: [],
    }),
    markdownFilename: () => "paper.md",
  });
  assert.equal(loads, 1);
  assert.equal(result.files.length, 2);
  assert.equal(result.outputs.length, 2);
  assert.notEqual(result.files[0], result.files[1]);
});

test("a safe per-file failure does not stop later PDFs", async () => {
  const result = await convertPdfBatch([namedPdf("bad.pdf"), namedPdf("good.pdf")], {
    validatePdfBlob: async (file) => {
      if (file.name === "bad.pdf") throw new PdfToMarkdownError("invalid_pdf");
      return { size: file.size };
    },
    loadPdfJs: async () => ({ getDocument() {} }),
    extractPdfDocument: async () => ({ pageCount: 1, pages: [] }),
    formatPdfAsMarkdown: () => formatted("kept\n"),
  });
  assert.deepEqual(result.failures.map(({ filename, code }) => [filename, code]), [
    ["bad.pdf", "invalid_pdf"],
  ]);
  assert.deepEqual(result.outputs.map(({ filename }) => filename), ["good.md"]);
});

test("per-file conversion passes a view backed by the file ArrayBuffer", async () => {
  const buffer = new ArrayBuffer(8);
  new Uint8Array(buffer).set([1, 2, 3, 4, 5, 6, 7, 8]);
  const file = {
    name: "owned.pdf",
    size: buffer.byteLength,
    async arrayBuffer() {
      return buffer;
    },
  };
  let extractorBytes;

  await convertPdfFile(file, pipeline({
    extractPdfDocument: async (bytes) => {
      extractorBytes = bytes;
      return { pageCount: 1, pages: [] };
    },
  }));

  assert.ok(extractorBytes instanceof Uint8Array);
  assert.equal(extractorBytes.buffer, buffer);
  assert.equal(extractorBytes.byteOffset, 0);
  assert.equal(extractorBytes.byteLength, buffer.byteLength);
  assert.deepEqual([...extractorBytes], [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("batch envelopes accept exact limits and reject overages before validation or reads", async () => {
  let validations = 0;
  await assert.rejects(
    () => convertPdfBatch(Array.from({ length: 21 }, (_, index) => sizedPdf(`${index}.pdf`, 1)), pipeline({
      validatePdfBlob: async () => { validations += 1; },
    })),
    hasCode("pdf_count_limit"),
  );
  await assert.rejects(
    () => convertPdfBatch([sizedPdf("too-large.pdf", PDF_TO_MARKDOWN_LIMITS.batchBytes + 1)], pipeline({
      validatePdfBlob: async () => { validations += 1; },
    })),
    hasCode("pdf_batch_size_limit"),
  );
  await assert.rejects(
    () => convertPdfBatch([sizedPdf("first.pdf", PDF_TO_MARKDOWN_LIMITS.batchBytes), sizedPdf("one-more.pdf", 1)], pipeline({
      validatePdfBlob: async () => { validations += 1; },
    })),
    hasCode("pdf_batch_size_limit"),
  );
  assert.equal(validations, 0);

  const exact = sizedPdf("all.pdf", PDF_TO_MARKDOWN_LIMITS.batchBytes);
  assert.deepEqual(validatePdfBatch([exact]), {
    files: [exact],
    bytes: PDF_TO_MARKDOWN_LIMITS.batchBytes,
  });
});

test("a batch of exactly 20 PDFs is validated and converted", async () => {
  const files = Array.from({ length: PDF_TO_MARKDOWN_LIMITS.batchFiles }, (_, index) => namedPdf(`${index}.pdf`));
  let validations = 0;
  let extractions = 0;
  const result = await convertPdfBatch(files, pipeline({
    validatePdfBlob: async (file) => {
      validations += 1;
      return { size: file.size };
    },
    extractPdfDocument: async () => {
      extractions += 1;
      return { pageCount: 1, pages: [] };
    },
  }));

  assert.equal(validations, PDF_TO_MARKDOWN_LIMITS.batchFiles);
  assert.equal(extractions, PDF_TO_MARKDOWN_LIMITS.batchFiles);
  assert.equal(result.outputs.length, PDF_TO_MARKDOWN_LIMITS.batchFiles);
  assert.equal(result.failures.length, 0);
});

test("invalid size metadata becomes invalid_pdf without corrupting the aggregate byte sum", async () => {
  const malformed = { name: "metadata.pdf", get size() { return "wrong"; } };
  const valid = namedPdf("kept.pdf");
  const result = await convertPdfBatch([malformed, valid], pipeline({
    validatePdfBlob: async (file) => {
      if (file === malformed) throw new PdfToMarkdownError("invalid_pdf");
      return { size: valid.size };
    },
  }));

  assert.equal(validatePdfBatch([malformed, sizedPdf("limit.pdf", PDF_TO_MARKDOWN_LIMITS.batchBytes)]).bytes, PDF_TO_MARKDOWN_LIMITS.batchBytes);
  assert.deepEqual(result.failures.map(({ filename, code }) => [filename, code]), [["metadata.pdf", "invalid_pdf"]]);
  assert.deepEqual(result.outputs.map(({ filename }) => filename), ["kept.md"]);
});

test("batch Markdown budget accepts the exact aggregate limit", async () => {
  let outputIndex = 0;
  const result = await convertPdfBatch([namedPdf("first.pdf"), namedPdf("second.pdf")], pipeline({
    formatPdfAsMarkdown: () => formatted((outputIndex += 1) === 1
      ? "a".repeat(25_000_000)
      : "b".repeat(25_000_000)),
  }));
  assert.equal(result.outputs.reduce((total, output) => total + output.markdown.length, 0), 50_000_000);
  assert.equal(result.failures.length, 0);
});

test("a Markdown overflow is discarded and a later smaller file can still fit", async () => {
  const markdowns = ["a".repeat(49_000_000), "b".repeat(2_000_000), "c".repeat(1_000_000)];
  const result = await convertPdfBatch([
    namedPdf("large.pdf"),
    namedPdf("too-much.pdf"),
    namedPdf("small.pdf"),
  ], pipeline({
    formatPdfAsMarkdown: () => formatted(markdowns.shift()),
  }));
  assert.deepEqual(result.outputs.map(({ filename }) => filename), ["large.md", "small.md"]);
  assert.deepEqual(result.failures.map(({ filename, code }) => [filename, code]), [["too-much.pdf", "batch_markdown_limit"]]);
});

test("unknown conversion errors become safe failures without source details", async () => {
  const result = await convertPdfBatch([namedPdf("private.pdf"), namedPdf("kept.pdf")], pipeline({
    validatePdfBlob: async (file) => {
      if (file.name === "private.pdf") throw new Error("PRIVATE SOURCE DETAIL");
      return { size: file.size };
    },
  }));
  const [failure] = result.failures;
  assert.deepEqual(failure, {
    filename: "private.pdf",
    code: "conversion_failed",
  });
  assert.deepEqual(Object.keys(failure).sort(), ["code", "filename"]);
  assert.equal("cause" in failure, false);
  assert.equal(JSON.stringify(result).includes("PRIVATE SOURCE DETAIL"), false);
  assert.deepEqual(result.outputs.map(({ filename }) => filename), ["kept.md"]);
});

test("progress records remain ordered and include nested page progress", async () => {
  const progress = [];
  await convertPdfBatch([namedPdf("one.pdf"), namedPdf("two.pdf")], pipeline({
    extractPdfDocument: async (_bytes, { onProgress }) => {
      onProgress(1, 2);
      onProgress(2, 2);
      return { pageCount: 2, pages: [] };
    },
    onProgress: (event) => progress.push(event),
  }));
  assert.deepEqual(progress, [
    { index: 0, total: 2, status: "processing" },
    { index: 0, total: 2, status: "processing", page: 1, pageTotal: 2 },
    { index: 0, total: 2, status: "processing", page: 2, pageTotal: 2 },
    { index: 0, total: 2, status: "completed" },
    { index: 1, total: 2, status: "processing" },
    { index: 1, total: 2, status: "processing", page: 1, pageTotal: 2 },
    { index: 1, total: 2, status: "processing", page: 2, pageTotal: 2 },
    { index: 1, total: 2, status: "completed" },
  ]);
  for (const record of progress) {
    assert.equal("filename" in record, false);
    assert.equal("message" in record, false);
  }
});

test("aborting before a file or during extraction stops later work and progress", async () => {
  const before = new AbortController();
  before.abort();
  await assert.rejects(
    () => convertPdfBatch([namedPdf("never.pdf")], { ...pipeline(), signal: before.signal }),
    { name: "AbortError" },
  );

  const controller = new AbortController();
  const progress = [];
  await assert.rejects(
    () => convertPdfBatch([namedPdf("first.pdf"), namedPdf("later.pdf")], pipeline({
      signal: controller.signal,
      extractPdfDocument: async (_bytes, { onProgress }) => {
        onProgress(1, 2);
        controller.abort();
        return { pageCount: 2, pages: [] };
      },
      onProgress: (event) => progress.push(`${event.index}:${event.status}${event.page ? `:${event.page}` : ""}`),
    })),
    { name: "AbortError" },
  );
  assert.deepEqual(progress, ["0:processing", "0:processing:1"]);
});

test("batch and per-file envelopes are frozen without mutating input arrays", async () => {
  const input = [namedPdf("first.pdf"), namedPdf("second.pdf")];
  const original = [...input];
  const single = await convertPdfFile(input[0], pipeline({
    formatPdfAsMarkdown: () => ({ ...formatted(), warnings: ["note"] }),
  }));
  const result = await convertPdfBatch(input, pipeline());

  assert.deepEqual(input, original);
  assert.ok(Object.isFrozen(single));
  assert.ok(Object.isFrozen(single.warnings));
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.files));
  assert.ok(Object.isFrozen(result.outputs));
  assert.ok(Object.isFrozen(result.failures));
  for (const record of [...result.files, ...result.outputs, ...result.failures]) assert.ok(Object.isFrozen(record));
});
