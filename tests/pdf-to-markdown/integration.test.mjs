import assert from "node:assert/strict";
import test from "node:test";

import { getDocument as pdfjsGetDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { extractPdfDocument } from "../../src/lib/pdf-to-markdown/extractor.mjs";
import { formatPdfAsMarkdown } from "../../src/lib/pdf-to-markdown/formatter.mjs";
import { convertPdfBatch } from "../../src/lib/pdf-to-markdown/converter.mjs";
import { validatePdfBlob } from "../../src/lib/pdf-to-markdown/validator.mjs";
import { createPdfFixture } from "./pdf-fixture.mjs";

const PAGE_HEIGHT = 792;
const title = "Full Width Layout Reconstruction Integration Fixture";

function pdfLine(text, {
  x = 50,
  top,
  size = 11,
  bold = false,
} = {}) {
  return {
    text,
    x,
    y: PAGE_HEIGHT - top,
    size,
    bold,
  };
}

function furniture(pageNumber) {
  return [
    pdfLine("Integration Fixture Manual", { x: 45, top: 30, size: 9 }),
    pdfLine(`Page ${pageNumber} of 3`, { x: 505, top: 770, size: 9 }),
  ];
}

function integrationPdf() {
  return createPdfFixture([
    [
      // Deliberately emit the right column before every left-column line.
      pdfLine("Right one", { x: 340, top: 160 }),
      pdfLine("Right two", { x: 340, top: 180 }),
      ...furniture(1),
      pdfLine(title, { x: 45, top: 82, size: 20, bold: true }),
      pdfLine("Left one", { x: 50, top: 160 }),
      pdfLine("Left two", { x: 50, top: 180 }),
      pdfLine("A deterministic conver-", { x: 50, top: 225 }),
      pdfLine("ter joins wrapped prose.", { x: 50, top: 243 }),
      pdfLine("- First integration item", { x: 50, top: 280 }),
      pdfLine("1) Ordered integration item", { x: 50, top: 304 }),
    ],
    [
      ...furniture(2),
      pdfLine("Field", { x: 50, top: 180, size: 12, bold: true }),
      pdfLine("Value", { x: 260, top: 180, size: 12, bold: true }),
      pdfLine("Privacy", { x: 50, top: 210 }),
      pdfLine("Local only", { x: 260, top: 210 }),
      pdfLine("Cost", { x: 50, top: 234 }),
      pdfLine("No fee", { x: 260, top: 234 }),
      pdfLine(
        "This deliberately wide paragraph line carries enough ordinary words to reach the column edge and continues",
        { x: 50, top: 690 },
      ),
    ],
    [
      // The continuation precedes furniture in stream order.
      pdfLine("across the final page.", { x: 50, top: 105 }),
      ...furniture(3),
      pdfLine("Final standalone paragraph about the converter.", { x: 50, top: 170 }),
    ],
  ], { title });
}

async function extractAndFormat(bytes) {
  const model = await extractPdfDocument(bytes, { getDocument: pdfjsGetDocument });
  return formatPdfAsMarkdown(model);
}

test("real PDF.js extraction formats a stable three-page structured document", async () => {
  const bytes = integrationPdf();
  const first = await extractAndFormat(bytes);
  const second = await extractAndFormat(bytes);

  assert.equal(first.markdown, second.markdown);
  assert.match(first.markdown, new RegExp(`^# ${title}$`, "mu"));
  assert.ok(first.markdown.indexOf("Left one") < first.markdown.indexOf("Right one"));
  assert.ok(first.markdown.indexOf("Left two") < first.markdown.indexOf("Right one"));
  assert.match(first.markdown, /deterministic converter joins wrapped prose/u);
  assert.match(first.markdown, /- First integration item/u);
  assert.match(first.markdown, /1\. Ordered integration item/u);
  assert.match(first.markdown, /\| --- \| --- \|/u);
  assert.match(first.markdown, /column edge and continues across the final page\./u);
  assert.match(first.markdown, /final page\.\n\nFinal standalone paragraph about the converter\./u);
  assert.doesNotMatch(first.markdown, /Integration Fixture Manual|Page \d of 3/u);
  assert.deepEqual(first.summary, second.summary);
  assert.equal(first.summary.pages, 3);
  assert.equal(first.summary.tables, 1);
  assert.equal(first.summary.listItems, 2);
});

test("real PDF batches keep ordered outputs, reject a signature-free Blob, and extract sequentially", async () => {
  const first = Object.assign(new Blob([integrationPdf()], { type: "application/pdf" }), { name: "first.pdf" });
  const invalid = Object.assign(new Blob(["not a PDF"], { type: "application/pdf" }), { name: "invalid.pdf" });
  const second = Object.assign(new Blob([integrationPdf()], { type: "application/pdf" }), { name: "second.pdf" });
  let active = 0;
  let maximum = 0;
  const result = await convertPdfBatch([first, invalid, second], {
    validatePdfBlob,
    loadPdfJs: async () => ({ getDocument: pdfjsGetDocument }),
    extractPdfDocument: async (bytes, options) => {
      active += 1;
      maximum = Math.max(maximum, active);
      try {
        return await extractPdfDocument(bytes, options);
      } finally {
        active -= 1;
      }
    },
    formatPdfAsMarkdown,
  });

  assert.deepEqual(result.outputs.map(({ filename }) => filename), ["first.md", "second.md"]);
  assert.deepEqual(result.failures.map(({ filename, code }) => [filename, code]), [["invalid.pdf", "invalid_pdf"]]);
  assert.equal(result.outputs[0].markdown, result.outputs[1].markdown);
  assert.equal(maximum, 1);
});
