import assert from "node:assert/strict";
import test from "node:test";

import {
  convertTranscriptBatch,
  convertTranscriptFile,
} from "../../src/lib/zoom-transcript-converter/converter.mjs";
import { TranscriptInputError } from "../../src/lib/zoom-transcript-converter/decode.mjs";

function file(name, text) {
  const bytes = new TextEncoder().encode(text);
  return {
    name,
    size: bytes.length,
    async arrayBuffer() { return bytes.buffer.slice(0); },
  };
}

function pipeline(overrides = {}) {
  return {
    decode: (bytes) => ({ text: new TextDecoder().decode(bytes), warnings: ["decoded"] }),
    looksLikeVtt: (text) => text.startsWith("WEBVTT"),
    parseVtt: () => ({ turns: [{ speaker: "Vtt", statement: "v", startTime: "00:00:01" }], warnings: [] }),
    parsePlainText: () => ({ turns: [{ speaker: "Text", statement: "t", startTime: "" }], warnings: [] }),
    normalize: (turns) => ({ turns, warnings: ["normalized"] }),
    renderText: () => "text output\n",
    renderDocx: async () => new Blob(["docx"]),
    ...overrides,
  };
}

test("per-file conversion supports TXT, DOCX, and both", async () => {
  const source = file("P12.txt", "plain");
  assert.deepEqual((await convertTranscriptFile(source, {}, pipeline())).outputs.map((item) => item.filename), ["P12_cleaned.docx"]);
  assert.deepEqual((await convertTranscriptFile(source, { format: "txt" }, pipeline())).outputs.map((item) => item.filename), ["P12_cleaned.txt"]);
  assert.deepEqual((await convertTranscriptFile(source, { format: "docx" }, pipeline())).outputs.map((item) => item.filename), ["P12_cleaned.docx"]);
  assert.deepEqual((await convertTranscriptFile(source, { format: "both" }, pipeline())).outputs.map((item) => item.filename), ["P12_cleaned.txt", "P12_cleaned.docx"]);
});

test("per-file DOCX conversion supplies a safe source title and bounded text preview", async () => {
  let docxTitle = "";
  const result = await convertTranscriptFile(file("P12.VTT", "plain"), { format: "docx" }, pipeline({
    renderText: () => "x".repeat(4_001),
    renderDocx: async (model) => {
      docxTitle = model.title;
      return new Blob(["docx"]);
    },
  }));
  assert.equal(docxTitle, "P12");
  assert.equal(result.preview.length, 4_000);
});

test("header-only VTT is detected independently from filename and fails with no usable turns", async () => {
  let vtt = 0;
  await assert.rejects(() => convertTranscriptFile(file("P4.txt", "WEBVTT\n"), { format: "txt" }, pipeline({
    parseVtt: () => { vtt += 1; return { turns: [], warnings: [] }; },
  })), { code: "no_usable_turns" });
  assert.equal(vtt, 1);
});

test("batch continues after a no-usable-turns file failure", async () => {
  const result = await convertTranscriptBatch([file("P1.txt", "empty"), file("P2.txt", "usable")], { format: "txt" }, pipeline({
    parsePlainText: (text) => text === "empty"
      ? { turns: [], warnings: [] }
      : { turns: [{ speaker: "A", statement: "usable", startTime: "" }], warnings: [] },
  }));
  assert.deepEqual(result.failures.map((failure) => failure.code), ["no_usable_turns"]);
  assert.deepEqual(result.outputs.map((output) => output.filename), ["P2_cleaned.txt"]);
});

test("batch conversion preserves progress order, continues after failure, and runs DOCX sequentially", async () => {
  const progress = [];
  let activeDocx = 0;
  let maximumDocx = 0;
  const result = await convertTranscriptBatch([
    file("P1.txt", "first"),
    file("P2.txt", "second"),
    file("P3.txt", "third"),
  ], { format: "docx" }, pipeline({
    readFile: async (source) => {
      if (source.name === "P2.txt") throw new Error("unreadable");
      return new Uint8Array(await source.arrayBuffer());
    },
    renderDocx: async () => {
      activeDocx += 1;
      maximumDocx = Math.max(maximumDocx, activeDocx);
      await Promise.resolve();
      activeDocx -= 1;
      return new Blob(["docx"]);
    },
    onProgress: ({ filename, status }) => progress.push(`${filename}:${status}`),
  }));
  assert.deepEqual(progress, [
    "P1.txt:processing", "P1.txt:completed",
    "P2.txt:processing", "P2.txt:failed",
    "P3.txt:processing", "P3.txt:completed",
  ]);
  assert.equal(maximumDocx, 1);
  assert.deepEqual(result.outputs.map((item) => item.filename), ["P1_cleaned.docx", "P3_cleaned.docx"]);
  assert.deepEqual(result.failures.map((item) => item.filename), ["P2.txt"]);
  assert.deepEqual(result.files.map((item) => item.filename), ["P1.txt", "P2.txt", "P3.txt"]);
});

test("batch file records receive the same globally collision-resolved output names", async () => {
  const result = await convertTranscriptBatch([file("P1.txt", "one"), file("p1.txt", "two")], { format: "txt" }, pipeline());
  assert.deepEqual(result.outputs.map((item) => item.filename), ["P1_cleaned.txt", "p1_cleaned-2.txt"]);
  assert.deepEqual(result.files.map((entry) => entry.outputs[0]?.filename), ["P1_cleaned.txt", "p1_cleaned-2.txt"]);
});

test("batch file records retain parsed turn counts for the browser ledger", async () => {
  const result = await convertTranscriptBatch([file("P1.txt", "one")], { format: "txt" }, pipeline({
    parsePlainText: () => ({ turns: [
      { speaker: "A", statement: "one", startTime: "" },
      { speaker: "B", statement: "two", startTime: "" },
    ], warnings: [] }),
  }));
  assert.equal(result.files[0].parsedTurns, 2);
  assert.equal(Object.isFrozen(result.files[0]), true);
});

test("batch rejects a parsed-turn aggregate overflow and observes cancellation between files", async () => {
  const result = await convertTranscriptBatch([file("P1.txt", "one"), file("P2.txt", "two")], {
    format: "txt",
    maxTurns: 1,
  }, pipeline({
    parsePlainText: (_text, options) => options.remainingTurns === 0
      ? { turns: [], warnings: ["Transcript turn limit reached; remaining content was ignored."] }
      : { turns: [{ speaker: "A", statement: "one", startTime: "" }], warnings: [] },
  }));
  assert.deepEqual(result.failures.map((item) => item.filename), ["P2.txt"]);

  const signal = { aborted: false };
  await assert.rejects(() => convertTranscriptBatch([file("P1.txt", "one"), file("P2.txt", "two")], { format: "txt" }, pipeline({
    onProgress: () => { signal.aborted = true; },
    signal,
  })), { name: "AbortError" });
});

test("batch turn budget charges parsed turns before normalization merges adjacent turns", async () => {
  const result = await convertTranscriptBatch([file("P1.txt", "first"), file("P2.txt", "second")], {
    format: "txt",
    maxTurns: 2,
  }, pipeline({
    parsePlainText: (_text, options) => options.remainingTurns === 0
      ? { turns: [], warnings: ["Transcript turn limit reached; remaining content was ignored."] }
      : { turns: [
        { speaker: "A", statement: "one", startTime: "" },
        { speaker: "A", statement: "two", startTime: "" },
      ], warnings: [] },
    normalize: (turns) => ({ turns: [{ ...turns[0], statement: "one two" }], warnings: [] }),
  }));
  assert.deepEqual(result.outputs.map((output) => output.filename), ["P1_cleaned.txt"]);
  assert.deepEqual(result.failures.map((failure) => failure.code), ["turn_limit"]);
});

test("batch preserves global count and aggregate-byte rejection before reads", async () => {
  let reads = 0;
  const api = pipeline({ readFile: async () => { reads += 1; return new Uint8Array(); } });
  await assert.rejects(() => convertTranscriptBatch(Array.from({ length: 101 }, (_, index) => file(`P${index}.txt`, "x")), {}, api), { code: "file_count_limit" });
  await assert.rejects(() => convertTranscriptBatch([
    { name: "too-large-one.txt", size: 30_000_000, async arrayBuffer() { return new ArrayBuffer(0); } },
    { name: "too-large-two.txt", size: 30_000_000, async arrayBuffer() { return new ArrayBuffer(0); } },
  ], {}, api), { code: "batch_size_limit" });
  assert.equal(reads, 0);
});

test("batch records unsupported and oversized files while valid files continue", async () => {
  const valid = file("P1.txt", "valid");
  const unsupported = file("P2.pdf", "not transcript");
  const oversized = {
    name: "P3.txt",
    size: 10_485_761,
    async arrayBuffer() { throw new Error("must not be read"); },
  };
  const result = await convertTranscriptBatch([valid, unsupported, oversized], { format: "txt" }, pipeline());
  assert.deepEqual(result.outputs.map((output) => output.filename), ["P1_cleaned.txt"]);
  assert.deepEqual(result.failures.map((failure) => failure.code), ["unsupported_extension", "file_size_limit"]);
  assert.deepEqual(result.failures.map((failure) => failure.message), [
    "Transcript files must end in .txt or .vtt.",
    "A transcript file exceeds the size limit.",
  ]);
});

test("batch exposes only whitelisted actionable validation reasons", async () => {
  const sources = [
    file("empty.txt", "empty"),
    file("binary.txt", "binary"),
    file("characters.txt", "characters"),
    file("no-turns.txt", "no-turns"),
    file("turn-limit.txt", "turn-limit"),
    file("secret.txt", "secret"),
  ];
  const result = await convertTranscriptBatch(sources, { format: "txt" }, pipeline({
    decode: (bytes, { filename }) => {
      if (filename === "empty.txt") throw new TranscriptInputError("empty_content");
      if (filename === "binary.txt") throw new TranscriptInputError("binary_content");
      if (filename === "characters.txt") throw new TranscriptInputError("character_limit");
      if (filename === "secret.txt") throw new Error("PRIVATE READ TOKEN");
      return { text: new TextDecoder().decode(bytes), warnings: [] };
    },
    parsePlainText: (text) => {
      if (text === "no-turns") return { turns: [], warnings: [] };
      if (text === "turn-limit") return { turns: [], warnings: ["Transcript turn limit reached; remaining content was ignored."] };
      return { turns: [{ speaker: "A", statement: text, startTime: "" }], warnings: [] };
    },
  }));
  assert.deepEqual(result.failures.map(({ code, message }) => ({ code, message })), [
    { code: "empty_content", message: "Transcript content is empty." },
    { code: "binary_content", message: "Transcript content appears to be binary." },
    { code: "character_limit", message: "Transcript content exceeds the character limit." },
    { code: "no_usable_turns", message: "Transcript has no usable turns." },
    { code: "turn_limit", message: "Transcript turns exceed the batch limit." },
    { code: "conversion_failed", message: "Transcript conversion failed." },
  ]);
  assert.equal(JSON.stringify(result).includes("PRIVATE READ TOKEN"), false);
});

test("batch records malformed file metadata while valid files continue", async () => {
  const progress = [];
  const result = await convertTranscriptBatch([
    file("P1.txt", "valid"),
    null,
  ], { format: "txt" }, pipeline({ onProgress: ({ filename }) => progress.push(filename) }));
  assert.deepEqual(result.outputs.map((output) => output.filename), ["P1_cleaned.txt"]);
  assert.deepEqual(result.failures.map((failure) => failure.code), ["invalid_file"]);
  assert.deepEqual(progress, ["P1.txt", "P1.txt", "", ""]);
});

test("batch reports every-file failures without retaining source files", async () => {
  const result = await convertTranscriptBatch([file("P1.txt", "one"), file("P2.txt", "two")], { format: "txt" }, pipeline({
    readFile: async () => { throw new Error("unreadable"); },
  }));
  assert.equal(result.outputs.length, 0);
  assert.deepEqual(result.failures.map((item) => item.filename), ["P1.txt", "P2.txt"]);
  assert.deepEqual(result.files.map((item) => item.file), [undefined, undefined]);
});
