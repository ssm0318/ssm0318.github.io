import assert from "node:assert/strict";
import test from "node:test";
import {
  BlobReader,
  Uint8ArrayWriter,
  ZipReader,
} from "@zip.js/zip.js";

import { renderTranscriptDocx } from "../../src/lib/zoom-transcript-converter/render-docx.mjs";

async function docxParts(blob) {
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const entries = await reader.getEntries();
    const result = new Map();
    for (const entry of entries) {
      if (!entry.directory) {
        result.set(entry.filename, new TextDecoder().decode(await entry.getData(new Uint8ArrayWriter())));
      }
    }
    return result;
  } finally {
    await reader.close();
  }
}

test("DOCX renderer produces a safe, styled US Letter document", async () => {
  const blob = await renderTranscriptDocx({
    title: "Cleaned transcript",
    turns: [{
      speaker: "Alice",
      startTime: "00:00:01",
      statement: "& < > \ud83d\ude80 \ud55c\uae00 \u0645\u0631\u062d\u0628\u0627 e\u0301\t\u0001safe",
    }],
  });
  assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");

  const entries = await docxParts(blob);
  for (const part of ["[Content_Types].xml", "word/document.xml", "word/styles.xml", "docProps/core.xml"]) {
    assert.ok(entries.has(part));
  }
  const documentXml = entries.get("word/document.xml");
  const stylesXml = entries.get("word/styles.xml");
  const coreXml = entries.get("docProps/core.xml");
  assert.match(documentXml, /Alice/u);
  assert.match(documentXml, /w:pgSz w:w="12240" w:h="15840"/u);
  assert.match(documentXml, /w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/u);
  assert.match(documentXml, /w:line="300"/u);
  assert.match(documentXml, /w:after="120"/u);
  assert.match(documentXml, /w:b\b/u);
  assert.match(documentXml, /w:color w:val="808080"/u);
  assert.match(stylesXml, /Calibri/u);
  assert.match(stylesXml, /w:sz w:val="22"/u);
  assert.match(stylesXml, /w:sz w:val="32"/u);
  assert.match(stylesXml, /w:color w:val="1F4E79"/u);
  assert.doesNotMatch(coreXml, /<dc:creator>[^<]+/u);
  assert.doesNotMatch(documentXml, /w:instrText|w:altChunk|Relationship[^>]+TargetMode="External"/u);
  assert.doesNotMatch(documentXml, /\u0001/u);
  const paragraphs = documentXml.match(/<w:p(?: |>)[^]*?<\/w:p>/gu) ?? [];
  const metadata = paragraphs.find((paragraph) => paragraph.includes("Alice"));
  const statement = paragraphs.find((paragraph) => paragraph.includes("safe"));
  assert.ok(metadata);
  assert.ok(statement);
  assert.doesNotMatch(metadata, /safe/u);
  assert.doesNotMatch(statement, /Alice/u);
  assert.match(metadata, /w:keepNext\/>/u);
});

test("DOCX renderer consistently omits timestamps when requested", async () => {
  const entries = await docxParts(await renderTranscriptDocx({
    turns: [{ speaker: "Alice", startTime: "00:00:01", statement: "Hello" }],
  }, { includeTimestamps: false }));
  assert.doesNotMatch(entries.get("word/document.xml"), /00:00:01/u);
});

test("DOCX renderer lazy-loads only through its injected adapter", async () => {
  let loaded = 0;
  await renderTranscriptDocx({ turns: [] }, {
    loadDocx: async () => {
      loaded += 1;
      return import("docx");
    },
  });
  assert.equal(loaded, 1);
});

test("DOCX Packer path leaves dormant vendor console methods untouched", async () => {
  const methods = ["log", "info", "warn", "error", "trace"];
  const original = Object.fromEntries(methods.map((name) => [name, console[name]]));
  const calls = [];
  try {
    for (const name of methods) console[name] = (...args) => calls.push([name, args]);
    const blob = await renderTranscriptDocx({
      title: "Console regression",
      turns: [{ speaker: "Alice", startTime: "00:00:01", statement: "Safe document text." }],
    });
    assert.ok(blob.size > 0);
    assert.deepEqual(calls, []);
  } finally {
    for (const name of methods) console[name] = original[name];
  }
});
