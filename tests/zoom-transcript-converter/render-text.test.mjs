import assert from "node:assert/strict";
import test from "node:test";

import {
  allocateOutputNames,
  renderTranscriptText,
  safeOutputBase,
} from "../../src/lib/zoom-transcript-converter/render-text.mjs";

test("TXT renderer formats turns with timestamps and exactly one terminal newline", () => {
  const text = renderTranscriptText({
    turns: [
      { speaker: "Alice", startTime: "00:00:01", statement: "Hello \ud83c\udf0d" },
      { speaker: "\u674e", startTime: "", statement: "\uc548\ub155" },
    ],
  });

  assert.equal(text, "Alice 00:00:01\nHello \ud83c\udf0d\n\n\u674e\n\uc548\ub155\n");
});

test("TXT renderer can omit timestamps and keeps blank turns out", () => {
  assert.equal(renderTranscriptText({
    turns: [
      { speaker: "Alice", startTime: "00:00:01", statement: "First" },
      { speaker: "Bob", startTime: "", statement: "Second" },
      { speaker: "Ignored", startTime: "", statement: "" },
    ],
  }, { includeTimestamps: false }), "Alice\nFirst\n\nBob\nSecond\n");
});

test("safe output bases remove only a suffix extension and unsafe filename characters", () => {
  assert.equal(safeOutputBase("P12.session.VTT"), "P12.session");
  assert.equal(safeOutputBase("folder/evil\\name\u0000. txt... "), "folder evil name txt");
  assert.equal(safeOutputBase("..."), "transcript");
});

test("output names resolve case-insensitive collisions deterministically", () => {
  assert.deepEqual(allocateOutputNames([
    { filename: "P12.VTT", format: "txt" },
    { filename: "p12.txt", format: "txt" },
    { filename: "P12.txt", format: "docx" },
  ]), ["P12_cleaned.txt", "p12_cleaned-2.txt", "P12_cleaned.docx"]);
});
