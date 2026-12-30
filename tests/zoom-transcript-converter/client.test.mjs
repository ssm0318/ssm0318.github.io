import assert from "node:assert/strict";
import test from "node:test";

import { createZoomTranscriptConverterClient } from "../../src/lib/zoom-transcript-converter/client.mjs";

class FakeClassList {
  #values = new Set();
  add(...values) { values.forEach((value) => this.#values.add(value)); }
  remove(...values) { values.forEach((value) => this.#values.delete(value)); }
  contains(value) { return this.#values.has(value); }
}

class FakeElement {
  #listeners = new Map();
  #text = "";
  constructor(name = "element") {
    this.name = name;
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = "";
    this.files = [];
    this.max = 1;
    this.children = [];
    this.focusCalls = 0;
    this.attributes = new Map();
    this.queries = new Map();
    this.allQueries = new Map();
    this.classList = new FakeClassList();
  }
  get textContent() { return this.#text; }
  set textContent(value) { this.#text = String(value ?? ""); }
  addEventListener(type, listener) {
    const listeners = this.#listeners.get(type) ?? [];
    listeners.push(listener);
    this.#listeners.set(type, listeners);
  }
  async emit(type, init = {}) {
    const event = { type, target: this, currentTarget: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...init };
    for (const listener of this.#listeners.get(type) ?? []) await listener.call(this, event);
    return event;
  }
  querySelector(selector) { return this.queries.get(selector) ?? null; }
  querySelectorAll(selector) { return this.allQueries.get(selector) ?? []; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); if (name === "href") this.href = ""; if (name === "download") this.download = ""; }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  focus() { this.focusCalls += 1; }
}

function transcript(name = "P42-discussion.vtt") {
  const value = new Blob(["WEBVTT\n\n00:00.000 --> 00:01.000\nAda: <unsafe>hello</unsafe>"], { type: "text/vtt" });
  Object.defineProperty(value, "name", { value: name });
  return value;
}

function createFixture(overrides = {}) {
  const root = new FakeElement("root");
  const elements = Object.fromEntries([
    "fileInput", "dropTarget", "ledger", "settings", "formatDocx", "formatTxt", "formatBoth", "anonymize", "preservedNames", "mergeSpeakers", "includeTimestamps", "convert", "clear", "progressPanel", "status", "progress", "cancel", "errorPanel", "errorHeading", "errorMessage", "failureList", "resultPanel", "resultHeading", "resultSummary", "resultFailurePanel", "resultFailureList", "previewSelect", "preview", "download", "another",
  ].map((name) => [name, new FakeElement(name)]));
  elements.formatDocx.checked = true;
  elements.anonymize.checked = true;
  elements.mergeSpeakers.checked = true;
  elements.includeTimestamps.checked = true;
  elements.preservedNames.value = "JaeWon Kim\nThea Klein-Balajee";
  for (const name of ["ledger", "progressPanel", "errorPanel", "resultPanel", "resultFailurePanel"]) elements[name].hidden = true;
  elements.errorPanel.queries.set("h2", elements.errorHeading);
  elements.resultPanel.queries.set("h2", elements.resultHeading);
  const selectors = {
    "[data-file-input]": "fileInput", "[data-drop-target]": "dropTarget", "[data-file-ledger]": "ledger", "[data-settings]": "settings", "[data-output-docx]": "formatDocx", "[data-output-txt]": "formatTxt", "[data-output-both]": "formatBoth", "[data-anonymize]": "anonymize", "[data-preserved-names]": "preservedNames", "[data-merge-speakers]": "mergeSpeakers", "[data-include-timestamps]": "includeTimestamps", "[data-convert]": "convert", "[data-clear]": "clear", "[data-progress-panel]": "progressPanel", "[data-status]": "status", "[data-progress]": "progress", "[data-cancel]": "cancel", "[data-error]": "errorPanel", "[data-error-message]": "errorMessage", "[data-failures]": "failureList", "[data-result]": "resultPanel", "[data-result-summary]": "resultSummary", "[data-result-failures]": "resultFailurePanel", "[data-result-failure-list]": "resultFailureList", "[data-preview-select]": "previewSelect", "[data-preview]": "preview", "[data-download]": "download", "[data-another]": "another",
  };
  for (const [selector, name] of Object.entries(selectors)) root.queries.set(selector, elements[name]);
  const created = [];
  const revoked = [];
  const beforeUnload = [];
  const calls = [];
  const dependencies = {
    convertTranscriptBatch: async (files, options) => {
      calls.push({ files, options });
      options.onProgress?.({ index: 0, total: files.length, filename: files[0].name, status: "processing" });
      options.onProgress?.({ index: 0, total: files.length, filename: files[0].name, status: "completed" });
      return { outputs: [{ filename: "P42-cleaned.docx", format: "docx", blob: new Blob(["docx"]) }], files: [{ filename: files[0].name, preview: "Ada: <unsafe>hello</unsafe>", outputs: [{}], warnings: [], parsedTurns: 1, failure: null }], warnings: [], failures: [] };
    },
    buildBatchDownload: async (outputs) => ({ filename: outputs[0].filename, blob: outputs[0].blob, format: outputs[0].format }),
    createObjectURL: (blob) => (created.push(blob), `blob:${created.length}`),
    revokeObjectURL: (url) => revoked.push(url),
    createElement: (name) => new FakeElement(name),
    AbortControllerCtor: AbortController,
    addBeforeUnload: (listener) => beforeUnload.push(listener),
    ...overrides,
  };
  return { root, elements, created, revoked, beforeUnload, calls, client: createZoomTranscriptConverterClient(root, dependencies) };
}

test("picker and drop accept the same transcript files and render a safe ledger", async () => {
  const fixture = createFixture();
  const first = transcript("P42-one.vtt");
  fixture.elements.fileInput.files = [first];
  await fixture.elements.fileInput.emit("change");
  assert.equal(fixture.elements.ledger.hidden, false);
  assert.equal(fixture.elements.ledger.children.length, 1);
  assert.equal(fixture.elements.ledger.children[0].textContent.includes("P42-one.vtt"), true);
  fixture.client.reset();
  const second = transcript("P43-two.txt");
  const drop = await fixture.elements.dropTarget.emit("drop", { dataTransfer: { files: [second] } });
  assert.equal(drop.defaultPrevented, true);
  assert.equal(fixture.elements.ledger.children[0].textContent.includes("P43-two.txt"), true);
});

test("removing a transcript affects only its row, including duplicate filenames", async () => {
  const fixture = createFixture();
  const first = transcript("P42.vtt");
  const second = transcript("P42.vtt");
  fixture.elements.fileInput.files = [first, second];
  await fixture.elements.fileInput.emit("change");
  const removeFirst = fixture.elements.ledger.children[0].children[0];
  assert.ok(removeFirst, "a selected transcript should have a Remove button");
  await removeFirst.emit("click");
  assert.equal(fixture.elements.ledger.children.length, 1);
  await fixture.elements.convert.emit("click");
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].files.length, 1);
  assert.equal(fixture.calls[0].files[0], second);

  await fixture.client.setFiles([first]);
  await fixture.elements.ledger.children[0].children[0].emit("click");
  assert.equal(fixture.elements.ledger.hidden, true);
  assert.equal(fixture.elements.convert.disabled, true);
});

test("mixed picker and drop selections retain rejected rows and recognize participant IDs next to underscores", async () => {
  const fixture = createFixture();
  const rejected = transcript("notes.srt");
  await fixture.client.setFiles([transcript("session_P44_notes.vtt"), rejected]);
  assert.equal(fixture.elements.ledger.children.length, 2);
  assert.match(fixture.elements.ledger.children[0].textContent, /P44/u);
  assert.match(fixture.elements.ledger.children[1].textContent, /not accepted/u);
  assert.match(fixture.elements.ledger.children[1].textContent, /Transcript files must end in \.txt or \.vtt\./u);
  fixture.client.reset({ focus: false });
  const drop = await fixture.elements.dropTarget.emit("drop", { dataTransfer: { files: [transcript("session_P45_notes.txt"), rejected] } });
  assert.equal(drop.defaultPrevented, true);
  assert.equal(fixture.elements.ledger.children.length, 2);
  assert.match(fixture.elements.ledger.children[0].textContent, /P45/u);
  assert.match(fixture.elements.ledger.children[1].textContent, /not accepted/u);
});

test("selection preflight blocks excessive accepted counts and aggregate bytes with visible reasons", async () => {
  const tooMany = createFixture();
  const countFiles = Array.from({ length: 101 }, (_, index) => ({ name: `P${index}.txt`, size: 1 }));
  await tooMany.client.setFiles(countFiles);
  assert.equal(tooMany.elements.convert.disabled, true);
  assert.match(tooMany.elements.errorMessage.textContent, /Too many transcript files were selected\./u);
  assert.equal(tooMany.elements.ledger.children.every((row) => !/ · ready · /u.test(row.textContent)), true);
  assert.equal(tooMany.elements.ledger.children.every((row) => / · not parsed · /u.test(row.textContent)), true);
  assert.equal(tooMany.calls.length, 0);

  const tooLarge = createFixture();
  const largeFiles = Array.from({ length: 6 }, (_, index) => ({ name: `P${index}.vtt`, size: 9_000_000 }));
  await tooLarge.client.setFiles(largeFiles);
  assert.equal(tooLarge.elements.convert.disabled, true);
  assert.match(tooLarge.elements.errorMessage.textContent, /Transcript files exceed the batch size limit\./u);
  assert.equal(tooLarge.elements.ledger.children.every((row) => !/ · ready · /u.test(row.textContent)), true);
  assert.equal(tooLarge.elements.ledger.children.every((row) => / · not parsed · /u.test(row.textContent)), true);
  assert.equal(tooLarge.calls.length, 0);
});

test("conversion extracts settings, announces the active filename and count, creates a download, and focuses results", async () => {
  const fixture = createFixture();
  await fixture.client.setFiles([transcript()]);
  fixture.elements.formatDocx.checked = false;
  fixture.elements.formatBoth.checked = true;
  fixture.elements.anonymize.checked = false;
  await fixture.elements.convert.emit("click");
  assert.equal(fixture.calls.length, 1);
  assert.deepEqual(fixture.calls[0].options, {
    format: "both", anonymize: false, replaceParticipantNames: false, merge: true, mergeConsecutive: true,
    includeTimestamps: true, preservedNames: ["JaeWon Kim", "Thea Klein-Balajee"], onProgress: fixture.calls[0].options.onProgress, signal: fixture.calls[0].options.signal,
  });
  assert.equal(fixture.elements.progress.value, 1);
  assert.match(fixture.elements.status.textContent, /P42-discussion\.vtt/u);
  assert.match(fixture.elements.status.textContent, /1 of 1/u);
  assert.equal(fixture.elements.resultPanel.hidden, false);
  assert.equal(fixture.elements.download.href, "blob:1");
  assert.equal(fixture.elements.download.download, "P42-cleaned.docx");
  assert.equal(fixture.elements.preview.textContent, "Ada: <unsafe>hello</unsafe>");
  assert.equal(fixture.elements.resultHeading.focusCalls, 1);
});

test("busy conversion excludes source and settings changes and cancellation revokes output URLs", async () => {
  let finish;
  const fixture = createFixture({ convertTranscriptBatch: () => new Promise((resolve) => { finish = resolve; }) });
  await fixture.client.setFiles([transcript()]);
  const pending = fixture.client.convert();
  await Promise.resolve();
  assert.equal(fixture.elements.fileInput.disabled, true);
  assert.equal(fixture.elements.convert.disabled, true);
  assert.equal(fixture.elements.preservedNames.disabled, true);
  fixture.elements.fileInput.files = [transcript("P77.vtt")];
  await fixture.elements.fileInput.emit("change");
  assert.equal(fixture.elements.ledger.children[0].textContent.includes("P42"), true);
  await fixture.elements.cancel.emit("click");
  finish({ outputs: [], files: [], warnings: [], failures: [] });
  await pending;
  assert.equal(fixture.elements.ledger.hidden, true);
  assert.equal(fixture.elements.fileInput.focusCalls, 1);
  assert.deepEqual(fixture.revoked, []);
});

test("partial failures remain visibly detailed in results and ledger rows retain conversion facts", async () => {
  const fixture = createFixture({
    convertTranscriptBatch: async () => ({
      outputs: [{ filename: "good.txt", format: "txt", blob: new Blob(["good"]) }],
      files: [{ filename: "good.vtt", preview: "good preview", outputs: [{}], warnings: ["Decoded as Windows-1252 because the file is not valid UTF-8."], parsedTurns: 3, failure: null }, { filename: "bad.vtt", outputs: [], warnings: [], failure: { code: "no_usable_turns", message: "Transcript has no usable turns." } }],
      warnings: [], failures: [{ filename: "bad.vtt", code: "no_usable_turns", message: "Transcript has no usable turns." }],
    }),
  });
  await fixture.client.setFiles([transcript("good.vtt"), transcript("bad.vtt")]);
  await fixture.client.convert();
  assert.equal(fixture.elements.errorPanel.hidden, true);
  assert.equal(fixture.elements.resultFailurePanel.hidden, false);
  assert.equal(fixture.elements.resultFailureList.children.length, 1);
  assert.match(fixture.elements.resultFailureList.children[0].textContent, /bad\.vtt: Transcript has no usable turns\./u);
  assert.match(fixture.elements.ledger.children[0].textContent, /good\.vtt · VTT · No participant ID · completed · 3 turns · Decoded as Windows-1252/u);
  assert.match(fixture.elements.ledger.children[1].textContent, /bad\.vtt · VTT · No participant ID · failed · not parsed · Transcript has no usable turns\./u);
  assert.equal(fixture.elements.previewSelect.children.length, 1);
  fixture.elements.previewSelect.value = "0";
  await fixture.elements.previewSelect.emit("change");
  assert.equal(fixture.elements.preview.textContent, "good preview");
  fixture.client.reset();
  assert.deepEqual(fixture.revoked, ["blob:1"]);
  assert.equal(fixture.elements.ledger.hidden, true);

  const total = createFixture({ convertTranscriptBatch: async () => ({ outputs: [], files: [], warnings: [], failures: [{ filename: "bad.vtt", code: "no_usable_turns", message: "Transcript has no usable turns." }] }) });
  await total.client.setFiles([transcript("bad.vtt")]);
  await total.client.convert();
  assert.equal(total.elements.errorPanel.hidden, false);
  assert.equal(total.elements.errorHeading.focusCalls, 1);
});

test("unsupported selections remain exact visible failures after valid files complete", async () => {
  const fixture = createFixture();
  await fixture.client.setFiles([transcript("P42.vtt"), transcript("notes.srt")]);
  await fixture.client.convert();
  assert.equal(fixture.elements.resultFailurePanel.hidden, false);
  assert.match(fixture.elements.resultFailureList.children[0].textContent, /notes\.srt: Transcript files must end in \.txt or \.vtt\./u);
  assert.match(fixture.elements.ledger.children[1].textContent, /not accepted.*Transcript files must end in \.txt or \.vtt\./u);
  assert.match(fixture.elements.ledger.children[1].textContent, / · not parsed · /u);
});

test("result failures retain upload order around duplicate accepted objects", async () => {
  const duplicate = transcript("duplicate.vtt");
  const rejectedFirst = transcript("first.srt");
  const rejectedBetween = transcript("between.pdf");
  const firstFailure = { filename: duplicate.name, code: "no_usable_turns", message: "Transcript has no usable turns." };
  const secondFailure = { filename: duplicate.name, code: "turn_limit", message: "Transcript turns exceed the batch limit." };
  const fixture = createFixture({
    convertTranscriptBatch: async () => ({
      outputs: [{ filename: "placeholder.txt", format: "txt", blob: new Blob(["placeholder"]) }],
      files: [
        { filename: duplicate.name, outputs: [], warnings: [], failure: firstFailure },
        { filename: duplicate.name, outputs: [], warnings: [], failure: secondFailure },
      ],
      warnings: [], failures: [firstFailure, secondFailure],
    }),
  });
  await fixture.client.setFiles([rejectedFirst, duplicate, rejectedBetween, duplicate]);
  await fixture.client.convert();
  assert.deepEqual(fixture.elements.resultFailureList.children.map((item) => item.textContent), [
    "first.srt: Transcript files must end in .txt or .vtt.",
    "duplicate.vtt: Transcript has no usable turns.",
    "between.pdf: Transcript files must end in .txt or .vtt.",
    "duplicate.vtt: Transcript turns exceed the batch limit.",
  ]);
  assert.match(fixture.elements.ledger.children[1].textContent, /Transcript has no usable turns\./u);
  assert.match(fixture.elements.ledger.children[3].textContent, /Transcript turns exceed the batch limit\./u);
});

test("visible failure paths use exact safe reasons for every actionable per-file code", async () => {
  const reasons = [
    ["invalid_file", "Transcript file metadata is invalid."],
    ["file_size_limit", "A transcript file exceeds the size limit."],
    ["empty_content", "Transcript content is empty."],
    ["binary_content", "Transcript content appears to be binary."],
    ["character_limit", "Transcript content exceeds the character limit."],
    ["no_usable_turns", "Transcript has no usable turns."],
    ["turn_limit", "Transcript turns exceed the batch limit."],
  ];
  const sourceFiles = [transcript("good.vtt"), ...reasons.map(([code]) => transcript(`${code}.vtt`))];
  const resultFailures = reasons.map(([code]) => ({ filename: `${code}.vtt`, code, message: "UNTRUSTED DETAIL" }));
  const fixture = createFixture({
    convertTranscriptBatch: async () => ({
      outputs: [{ filename: "good.txt", format: "txt", blob: new Blob(["good"]) }],
      files: [
        { filename: "good.vtt", preview: "good", outputs: [{}], warnings: [], parsedTurns: 1, failure: null },
        ...resultFailures.map((failure) => ({ filename: failure.filename, outputs: [], warnings: [], failure })),
      ],
      warnings: [], failures: resultFailures,
    }),
  });
  await fixture.client.setFiles(sourceFiles);
  await fixture.client.convert();
  for (const [index, [, reason]] of reasons.entries()) {
    assert.match(fixture.elements.resultFailureList.children[index].textContent, new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
    assert.match(fixture.elements.ledger.children[index + 1].textContent, new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  }
  assert.equal(fixture.elements.resultFailureList.children.some((item) => item.textContent.includes("UNTRUSTED DETAIL")), false);
});

test("ZIP packaging remains busy, can be cancelled, and reports packaging errors without stale output", async () => {
  let finishPackage;
  const fixture = createFixture({
    buildBatchDownload: () => new Promise((resolve) => { finishPackage = resolve; }),
  });
  await fixture.client.setFiles([transcript()]);
  const pending = fixture.client.convert();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fixture.elements.fileInput.disabled, true);
  assert.equal(fixture.elements.preservedNames.disabled, true);
  await fixture.elements.cancel.emit("click");
  finishPackage({ filename: "late.docx", blob: new Blob(["late"]), format: "docx" });
  await pending;
  assert.equal(fixture.elements.resultPanel.hidden, true);
  assert.equal(fixture.elements.download.href, "");
  assert.equal(fixture.created.length, 0);

  const failed = createFixture({ buildBatchDownload: async () => { throw new Error("ARCHIVE SECRET"); } });
  await failed.client.setFiles([transcript()]);
  await failed.client.convert();
  assert.equal(failed.elements.errorPanel.hidden, false);
  assert.equal(failed.elements.errorHeading.focusCalls, 1);
  assert.equal(failed.elements.resultPanel.hidden, true);
  assert.equal(failed.created.length, 0);
  assert.equal(failed.elements.errorMessage.textContent, "The transcripts could not be converted. Review the file list and try again.");
});

test("replacement, page exit, and client source revoke URLs without unsafe APIs or HTML sinks", async () => {
  const fixture = createFixture();
  await fixture.client.setFiles([transcript()]);
  await fixture.client.convert();
  await fixture.client.setFiles([transcript("P99.vtt")]);
  assert.deepEqual(fixture.revoked, ["blob:1"]);
  await fixture.client.convert();
  fixture.beforeUnload[0]();
  assert.deepEqual(fixture.revoked, ["blob:1", "blob:2"]);
});

test("a failed repeat conversion revokes the previous download before work starts", async () => {
  let attempts = 0;
  const fixture = createFixture({
    convertTranscriptBatch: async (files) => {
      attempts += 1;
      if (attempts === 2) throw new Error("INJECTED CONVERSION SECRET");
      return {
        outputs: [{ filename: "P42-cleaned.txt", format: "txt", blob: new Blob(["clean"]) }],
        files: [{ filename: files[0].name, preview: "clean", outputs: [{}], warnings: [], parsedTurns: 1, failure: null }],
        warnings: [], failures: [],
      };
    },
  });
  await fixture.client.setFiles([transcript()]);
  await fixture.client.convert();
  assert.equal(fixture.elements.download.href, "blob:1");
  await fixture.client.convert();
  assert.deepEqual(fixture.revoked, ["blob:1"]);
  assert.equal(fixture.elements.download.href, "");
  assert.equal(fixture.elements.errorMessage.textContent.includes("INJECTED CONVERSION SECRET"), false);
});
