import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BlobReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";

import { buildBatchDownload } from "../../src/lib/zoom-transcript-converter/archive.mjs";
import { normalizeTurns } from "../../src/lib/zoom-transcript-converter/normalize.mjs";
import { parsePlainText } from "../../src/lib/zoom-transcript-converter/parse-text.mjs";
import { parseVtt } from "../../src/lib/zoom-transcript-converter/parse-vtt.mjs";
import { renderTranscriptDocx } from "../../src/lib/zoom-transcript-converter/render-docx.mjs";
import { renderTranscriptText } from "../../src/lib/zoom-transcript-converter/render-text.mjs";

const OUTPUT_DIRECTORY = resolve(process.cwd(), ".tmp/zoom-transcript-docx-qa");
const VTT_FILENAME = "session-P042-render-qa.vtt";
const DOCX_FILENAME = "representative.docx";
const TEXT_FILENAME = "representative.txt";
const ARCHIVE_FILENAME = "representative.zip";
const XML_INVALID_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u;

function cue(seconds, speaker, statement) {
  const timestamp = `00:${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.000`;
  return `${timestamp} --> 00:${String(Math.floor((seconds + 4) / 60)).padStart(2, "0")}:${String((seconds + 4) % 60).padStart(2, "0")}.000\n${speaker}: ${statement}`;
}

function buildRepresentativeVtt() {
  const cues = [
    cue(2, "Alice", "No invented punctuation"),
    cue(1, "Bob", "still none"),
    cue(8, "JaeWon Kim", "XML &amp; &lt;angle&gt;, emoji 🚀, CJK 你好, Arabic مرحبا, and cafe\u0301."),
    cue(14, "Thea Klein-Balajee", "Preserved names stay readable; punctuation remains intact."),
  ];
  for (let index = 0; index < 40; index += 1) {
    const speaker = index % 2 === 0 ? "JaeWon Kim" : "Guest Speaker";
    const statement = `Render QA turn ${String(index + 1).padStart(2, "0")}: this deliberately ordinary transcript statement wraps naturally across the page while keeping speaker metadata, timestamp treatment, and comfortable spacing easy to review.`;
    cues.push(cue(20 + index * 7, speaker, statement));
  }
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

async function unzip(blob) {
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const entries = await reader.getEntries();
    const parts = new Map();
    for (const entry of entries) {
      if (!entry.directory) parts.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
    }
    return { entries, parts };
  } finally {
    await reader.close();
  }
}

function text(bytes) {
  return new TextDecoder().decode(bytes);
}

function assertDocxStructure(parts) {
  for (const required of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "docProps/core.xml"]) {
    assert.ok(parts.has(required), `DOCX is missing ${required}`);
  }
  const documentXml = text(parts.get("word/document.xml"));
  const stylesXml = text(parts.get("word/styles.xml"));
  const coreXml = text(parts.get("docProps/core.xml"));
  const relationships = [...parts.entries()]
    .filter(([name]) => name.endsWith(".rels"))
    .map(([, bytes]) => text(bytes))
    .join("\n");

  assert.match(documentXml, /w:pgSz w:w="12240" w:h="15840"/u);
  assert.match(documentXml, /w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/u);
  assert.match(stylesXml, /Calibri/u);
  assert.match(stylesXml, /w:sz w:val="22"/u);
  assert.match(stylesXml, /w:sz w:val="32"/u);
  assert.match(stylesXml, /w:color w:val="1F4E79"/u);
  assert.match(documentXml, /JaeWon Kim/u);
  assert.match(documentXml, /P042/u);
  assert.match(documentXml, /&amp; &lt;angle&gt;/u);
  assert.match(documentXml, /🚀/u);
  assert.match(documentXml, /你好/u);
  assert.match(documentXml, /مرحبا/u);
  assert.match(documentXml, /café/u);
  assert.doesNotMatch(coreXml, /<(?:dc:creator|cp:lastModifiedBy)>[^<]+/u);
  assert.doesNotMatch(documentXml, /w:instrText|w:fldChar|w:hyperlink|w:altChunk/iu);
  assert.doesNotMatch(relationships, /TargetMode="External"/iu);
  for (const [name, bytes] of parts) {
    if (name.endsWith(".xml")) assert.doesNotMatch(text(bytes), XML_INVALID_CONTROLS, `${name} contains an XML-invalid control`);
  }
  assert.ok(![...parts.keys()].some((name) => /(?:vbaProject|macros|activeX|embeddings)/iu.test(name)), "DOCX must not contain macros or embedded active content");
}

async function main() {
  const parsedVtt = parseVtt(buildRepresentativeVtt());
  const parsedText = parsePlainText("A final unstructured Transcript turn has no timestamp and remains visible in every output.");
  assert.equal(parsedVtt.warnings.length, 0);
  assert.deepEqual(parsedText.turns, [{
    speaker: "Transcript",
    statement: "A final unstructured Transcript turn has no timestamp and remains visible in every output.",
    startTime: "",
  }]);

  const normalized = normalizeTurns([...parsedVtt.turns, ...parsedText.turns], { filename: VTT_FILENAME });
  assert.equal(normalized.participantId, "P042");
  assert.deepEqual(normalized.turns.slice(0, 3), [
    { speaker: "P042", statement: "No invented punctuation still none", startTime: "00:00:01" },
    { speaker: "JaeWon Kim", statement: "XML & <angle>, emoji 🚀, CJK 你好, Arabic مرحبا, and cafe\u0301.", startTime: "00:00:08" },
    { speaker: "Thea Klein-Balajee", statement: "Preserved names stay readable; punctuation remains intact.", startTime: "00:00:14" },
  ]);
  assert.ok(normalized.turns.some((turn) => turn.speaker === "P042"));
  assert.ok(normalized.turns.some((turn) => turn.speaker === "JaeWon Kim"));
  assert.ok(normalized.turns.some((turn) => turn.speaker === "Thea Klein-Balajee"));
  assert.deepEqual(normalized.turns.at(-1), parsedText.turns[0]);

  const model = Object.freeze({ title: "P042 render QA transcript", turns: normalized.turns });
  const transcriptText = renderTranscriptText(model);
  assert.ok(transcriptText.startsWith("P042 00:00:01\nNo invented punctuation still none\n\nJaeWon Kim 00:00:08\nXML & <angle>, emoji 🚀, CJK 你好, Arabic مرحبا, and cafe\u0301.\n\n"));
  assert.ok(transcriptText.endsWith("Transcript\nA final unstructured Transcript turn has no timestamp and remains visible in every output.\n"));
  assert.match(transcriptText, /\n$/u);
  assert.doesNotMatch(transcriptText, /\n\n$/u);
  assert.equal((transcriptText.match(/P042 00:/gu) ?? []).length, 21);

  const docx = await renderTranscriptDocx(model);
  const docxBytes = new Uint8Array(await docx.arrayBuffer());
  assert.ok(docxBytes.byteLength > 0);
  assert.deepEqual([...docxBytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const { parts } = await unzip(docx);
  assertDocxStructure(parts);

  const archive = await buildBatchDownload([
    { filename: TEXT_FILENAME, blob: new Blob([transcriptText], { type: "text/plain;charset=utf-8" }), format: "txt" },
    { filename: DOCX_FILENAME, blob: docx, format: "docx" },
  ]);
  const unpackedArchive = await unzip(archive.blob);
  const archiveBytes = new Uint8Array(await archive.blob.arrayBuffer());
  assert.ok(archiveBytes.byteLength > 0);
  assert.deepEqual([...archiveBytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  assert.deepEqual(unpackedArchive.entries.map((entry) => entry.filename), [TEXT_FILENAME, DOCX_FILENAME]);
  assert.equal(unpackedArchive.entries[1].compressionMethod, 0);
  assert.deepEqual(unpackedArchive.parts.get(TEXT_FILENAME), new TextEncoder().encode(transcriptText));
  assert.deepEqual(unpackedArchive.parts.get(DOCX_FILENAME), docxBytes);

  await mkdir(OUTPUT_DIRECTORY, { recursive: true });
  await Promise.all([
    writeFile(join(OUTPUT_DIRECTORY, TEXT_FILENAME), transcriptText),
    writeFile(join(OUTPUT_DIRECTORY, DOCX_FILENAME), docxBytes),
    writeFile(join(OUTPUT_DIRECTORY, ARCHIVE_FILENAME), archiveBytes),
  ]);
  process.stdout.write(`Generated ${DOCX_FILENAME}, ${TEXT_FILENAME}, and ${ARCHIVE_FILENAME} in ${OUTPUT_DIRECTORY}\n`);
}

await main();
