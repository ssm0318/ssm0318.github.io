import assert from "node:assert/strict";
import test from "node:test";

import { PDF_TO_MARKDOWN_LIMITS } from "../../src/lib/pdf-to-markdown/constants.mjs";
import { PdfToMarkdownError, pdfToMarkdownMessage } from "../../src/lib/pdf-to-markdown/diagnostic.mjs";
import { markdownFilename, validatePdfBlob } from "../../src/lib/pdf-to-markdown/validator.mjs";

const DIAGNOSTIC_CODES = [
  "empty_pdf",
  "pdf_size_limit",
  "invalid_pdf",
  "malformed_pdf",
  "password_pdf",
  "pdf_page_limit",
  "pdf_item_limit",
  "pdf_text_limit",
  "markdown_limit",
  "no_extractable_text",
  "pdf_count_limit",
  "pdf_batch_size_limit",
  "batch_markdown_limit",
  "conversion_failed",
];

function hasCode(code) {
  return (error) => error instanceof PdfToMarkdownError
    && error.code === code
    && !("cause" in error);
}

function fakeBlob(size, header, calls = []) {
  return {
    size,
    slice(start, end) {
      calls.push([start, end]);
      const bytes = new TextEncoder().encode(header);
      return {
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
      };
    },
  };
}

class TrackingBlob extends Blob {
  constructor(parts, calls) {
    super(parts);
    this.calls = calls;
  }

  slice(start, end, contentType) {
    this.calls.push([start, end]);
    return super.slice(start, end, contentType);
  }
}

test("exports frozen PDF conversion limits and fixed safe diagnostics", () => {
  assert.deepEqual(PDF_TO_MARKDOWN_LIMITS, {
    inputBytes: 52_428_800,
    signatureBytes: 1_024,
    pages: 500,
    textItems: 50_000,
    sourceTextCodeUnits: 20_000_000,
    markdownCodeUnits: 10_000_000,
    batchFiles: 20,
    batchBytes: 262_144_000,
    batchMarkdownCodeUnits: 50_000_000,
  });
  assert.ok(Object.isFrozen(PDF_TO_MARKDOWN_LIMITS));

  for (const code of DIAGNOSTIC_CODES) {
    const first = new PdfToMarkdownError(code);
    const second = new PdfToMarkdownError(code);
    assert.equal(first.name, "PdfToMarkdownError");
    assert.equal(first.code, code);
    assert.equal(first.message, second.message);
    assert.ok(first.message.length > 0);
    assert.deepEqual(Object.keys(first), ["code"]);
    assert.equal("cause" in first, false);
  }

  assert.equal(pdfToMarkdownMessage("unknown"), pdfToMarkdownMessage("conversion_failed"));
});

test("accepts a PDF signature within the first 1,024 bytes", async () => {
  const blob = new Blob([new Uint8Array(1_019), "%PDF-1.7\nbody"]);
  const result = await validatePdfBlob(blob);

  assert.deepEqual(result, { size: blob.size });
  assert.ok(Object.isFrozen(result));
});

test("rejects empty, oversized, and signature-free blobs with stable codes", async () => {
  const oversizeReads = [];

  await assert.rejects(() => validatePdfBlob(new Blob([])), hasCode("empty_pdf"));
  await assert.rejects(
    () => validatePdfBlob(fakeBlob(PDF_TO_MARKDOWN_LIMITS.inputBytes + 1, "%PDF-", oversizeReads)),
    hasCode("pdf_size_limit"),
  );
  await assert.rejects(
    () => validatePdfBlob(new Blob(["not a pdf"])),
    hasCode("invalid_pdf"),
  );
  await assert.rejects(
    () => validatePdfBlob(fakeBlob(8, "%PDF-1.7")),
    hasCode("invalid_pdf"),
  );
  assert.deepEqual(oversizeReads, []);
});

test("reads no more than the signature window and rejects a signature beyond it", async () => {
  const calls = [];
  const blob = new TrackingBlob(["%PDF-1.7", new Uint8Array(7_992)], calls);
  assert.deepEqual(await validatePdfBlob(blob), { size: 8_000 });
  assert.deepEqual(calls, [[0, PDF_TO_MARKDOWN_LIMITS.signatureBytes]]);

  const tooLate = new Blob([new Uint8Array(1_020), "%PDF-1.7"]);
  await assert.rejects(() => validatePdfBlob(tooLate), hasCode("invalid_pdf"));
});

test("creates a safe Markdown filename", () => {
  assert.equal(markdownFilename(" Draft (final).PDF "), "Draft-final.md");
  assert.equal(markdownFilename("___"), "document.md");
});

test("normalizes Unicode filenames and caps the basename at 120 code points", () => {
  assert.equal(markdownFilename("  Cafe\u0301 東京 2026.pdf  "), "Café-東京-2026.md");
  const astralLetter = "𐐀";
  const longName = `${astralLetter.repeat(121)}.pdf`;
  const basename = markdownFilename(longName).slice(0, -3);
  assert.equal(Array.from(basename).length, 120);
  assert.equal(basename, astralLetter.repeat(120));
});
