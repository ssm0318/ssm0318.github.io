import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PdfToMarkdownError } from "../../src/lib/pdf-to-markdown/diagnostic.mjs";
import {
  createPdfDownloadLifecycle,
  createPdfRunLifecycle,
  createPdfToMarkdownClient,
} from "../../src/lib/pdf-to-markdown/client.mjs";

const SUMMARY_KEYS = [
  "pages",
  "words",
  "headings",
  "list-items",
  "tables",
  "empty-pages",
];

class FakeClassList {
  #values = new Set();

  add(...values) {
    for (const value of values) this.#values.add(value);
  }

  remove(...values) {
    for (const value of values) this.#values.delete(value);
  }

  contains(value) {
    return this.#values.has(value);
  }
}

class FakeElement {
  #listeners = new Map();
  #textContent = "";

  constructor(name = "element") {
    this.name = name;
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.max = 1;
    this.files = [];
    this.children = [];
    this.focusCalls = 0;
    this.clickCalls = 0;
    this.textHistory = [];
    this.attributes = new Map();
    this.queries = new Map();
    this.allQueries = new Map();
    this.classList = new FakeClassList();
    this.href = "";
    this.download = "";
  }

  get textContent() {
    return this.#textContent;
  }

  set textContent(value) {
    this.#textContent = String(value ?? "");
    this.textHistory.push(this.#textContent);
  }

  addEventListener(type, listener) {
    const listeners = this.#listeners.get(type) ?? [];
    listeners.push(listener);
    this.#listeners.set(type, listeners);
  }

  async emit(type, init = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...init,
    };
    for (const listener of this.#listeners.get(type) ?? []) {
      await listener.call(this, event);
    }
    return event;
  }

  querySelector(selector) {
    return this.queries.get(selector) ?? null;
  }

  querySelectorAll(selector) {
    return this.allQueries.get(selector) ?? [];
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "href") this.href = "";
    if (name === "download") this.download = "";
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  replaceChildren(...children) {
    this.children = children;
  }

  append(...children) {
    this.children.push(...children);
  }

  focus() {
    this.focusCalls += 1;
  }

  click() {
    this.clickCalls += 1;
  }
}

function namedPdf(name = "paper.pdf", contents = "%PDF-1.7\n") {
  const blob = new Blob([contents], { type: "application/pdf" });
  Object.defineProperty(blob, "name", { value: name });
  return blob;
}

function summary(pages = 1, words = 10) {
  return Object.freeze({
    pages,
    words,
    headings: pages,
    listItems: pages + 1,
    tables: pages - 1,
    pagesWithoutText: 0,
  });
}

function success(sourceFilename, markdown = `# ${sourceFilename}`, overrides = {}) {
  return Object.freeze({
    filename: sourceFilename.replace(/\.pdf$/iu, ".md"),
    sourceFilename,
    markdown,
    summary: summary(),
    warnings: Object.freeze([]),
    ...overrides,
  });
}

function failure(filename, code = "conversion_failed") {
  return Object.freeze({ filename, code });
}

function batch(files) {
  const outputs = files.map((file) => success(file.name));
  return Object.freeze({
    files: Object.freeze(outputs),
    outputs: Object.freeze(outputs),
    failures: Object.freeze([]),
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createRootFixture() {
  const root = new FakeElement("root");
  const elements = {
    fileInput: new FakeElement("file input"),
    convert: new FakeElement("convert button"),
    dropTarget: new FakeElement("drop target"),
    ledger: new FakeElement("file ledger"),
    progressPanel: new FakeElement("progress panel"),
    status: new FakeElement("status"),
    progress: new FakeElement("progress"),
    cancel: new FakeElement("cancel"),
    errorPanel: new FakeElement("error panel"),
    errorHeading: new FakeElement("error heading"),
    errorMessage: new FakeElement("error message"),
    errorReset: new FakeElement("error reset"),
    resultPanel: new FakeElement("result panel"),
    resultHeading: new FakeElement("result heading"),
    resultSummary: new FakeElement("result summary"),
    resultFailures: new FakeElement("result failures"),
    resultFailureList: new FakeElement("result failure list"),
    resultSelectWrap: new FakeElement("result select wrap"),
    resultSelect: new FakeElement("result select"),
    warningPanel: new FakeElement("warning panel"),
    warnings: new FakeElement("warnings"),
    output: new FakeElement("output"),
    copy: new FakeElement("copy"),
    copyStatus: new FakeElement("copy status"),
    download: new FakeElement("download button"),
    downloadAnchor: new FakeElement("download anchor"),
    resultReset: new FakeElement("result reset"),
    summary: Object.fromEntries(
      SUMMARY_KEYS.map((key) => [key, new FakeElement(`summary ${key}`)]),
    ),
  };

  for (const name of [
    "ledger",
    "progressPanel",
    "errorPanel",
    "resultPanel",
    "resultFailures",
    "resultSelectWrap",
    "warningPanel",
  ]) {
    elements[name].hidden = true;
  }
  elements.errorPanel.queries.set("h2", elements.errorHeading);
  elements.resultPanel.queries.set("h2", elements.resultHeading);

  for (const [selector, element] of [
    ["[data-file-input]", elements.fileInput],
    ["[data-convert]", elements.convert],
    ["[data-drop-target]", elements.dropTarget],
    ["[data-file-ledger]", elements.ledger],
    ["[data-progress-panel]", elements.progressPanel],
    ["[data-status]", elements.status],
    ["[data-progress]", elements.progress],
    ["[data-cancel]", elements.cancel],
    ["[data-error]", elements.errorPanel],
    ["[data-error-message]", elements.errorMessage],
    ["[data-result]", elements.resultPanel],
    ["[data-result-summary]", elements.resultSummary],
    ["[data-result-failures]", elements.resultFailures],
    ["[data-result-failure-list]", elements.resultFailureList],
    ["[data-result-select-wrap]", elements.resultSelectWrap],
    ["[data-result-select]", elements.resultSelect],
    ["[data-warning-panel]", elements.warningPanel],
    ["[data-warnings]", elements.warnings],
    ["[data-markdown-output]", elements.output],
    ["[data-copy]", elements.copy],
    ["[data-copy-status]", elements.copyStatus],
    ["[data-download]", elements.download],
    ["[data-download-anchor]", elements.downloadAnchor],
  ]) {
    root.queries.set(selector, element);
  }
  for (const key of SUMMARY_KEYS) {
    root.queries.set(`[data-summary-${key}]`, elements.summary[key]);
  }
  root.allQueries.set("[data-reset]", [elements.errorReset, elements.resultReset]);
  return { root, elements };
}

function clientFixture(overrides = {}) {
  const { root, elements } = createRootFixture();
  const conversionCalls = [];
  const downloadCalls = [];
  const created = [];
  const revoked = [];
  const clipboard = [];
  const beforeUnload = [];
  const dependencies = {
    validatePdfBlob: async () => Object.freeze({ size: 1 }),
    loadPdfJs: async () => ({ getDocument() {} }),
    extractPdfDocument: async (_bytes, { onProgress }) => {
      onProgress?.(1, 1);
      return Object.freeze({ pageCount: 1, pages: Object.freeze([]) });
    },
    formatPdfAsMarkdown: () => Object.freeze({
      markdown: "legacy result",
      summary: summary(),
      warnings: Object.freeze([]),
    }),
    markdownFilename: (name) => String(name).replace(/\.pdf$/iu, ".md"),
    convertPdfBatch: async (files, options) => {
      conversionCalls.push({ files, options });
      for (let index = 0; index < files.length; index += 1) {
        options.onProgress?.({ index, total: files.length, status: "processing", page: 1, pageTotal: 1 });
        options.onProgress?.({ index, total: files.length, status: "completed" });
      }
      return batch(files);
    },
    buildPdfBatchDownload: async (outputs, options) => {
      downloadCalls.push({ outputs, options });
      return {
        filename: outputs.length === 1 ? outputs[0].filename : "pdfs-to-markdown.zip",
        blob: new Blob(outputs.map((output) => output.markdown)),
        format: outputs.length === 1 ? "markdown" : "zip",
      };
    },
    clipboard: { writeText: async (value) => clipboard.push(value) },
    createObjectURL: (blob) => {
      created.push(blob);
      return `blob:download-${created.length}`;
    },
    revokeObjectURL: (url) => revoked.push(url),
    BlobCtor: Blob,
    AbortControllerCtor: AbortController,
    createElement: (name) => new FakeElement(name),
    addBeforeUnload: (listener) => beforeUnload.push(listener),
    ...overrides,
  };

  const client = createPdfToMarkdownClient(root, dependencies);
  return {
    root,
    elements,
    client,
    conversionCalls,
    downloadCalls,
    clipboard,
    created,
    revoked,
    beforeUnload,
    process: (files) => client.processFiles(files),
  };
}

test("one active run ignores stale completion after reset", () => {
  const lifecycle = createPdfRunLifecycle();
  const first = lifecycle.begin();
  assert.equal(typeof first, "number");
  assert.equal(lifecycle.begin(), null);
  lifecycle.cancel();
  assert.equal(lifecycle.finish(first), false);
  assert.equal(lifecycle.busy, false);
});

test("download lifecycle accepts Blob packages and preserves Markdown replacement", async () => {
  const created = [];
  const revoked = [];
  const lifecycle = createPdfDownloadLifecycle({
    createObjectURL: (blob) => (created.push(blob), `blob:${created.length}`),
    revokeObjectURL: (url) => revoked.push(url),
  });
  assert.equal(lifecycle.replace("one"), "blob:1");
  const packageBlob = new Blob(["two"], { type: "application/zip" });
  assert.equal(lifecycle.replaceBlob(packageBlob), "blob:2");
  lifecycle.clear();
  lifecycle.clear();
  assert.equal(await created[0].text(), "one");
  assert.equal(created[1], packageBlob);
  assert.deepEqual(revoked, ["blob:1", "blob:2"]);
});

test("picker and drop stage PDFs and conversion skips individually removed files", async () => {
  const fixture = clientFixture();
  const pickerFiles = [namedPdf("one.pdf"), namedPdf("two.pdf")];
  fixture.elements.fileInput.files = pickerFiles;
  await fixture.elements.fileInput.emit("change");
  assert.equal(fixture.conversionCalls.length, 0, "selecting files should not start conversion");
  await fixture.elements.ledger.children[0].children[0].emit("click");
  await fixture.elements.convert.emit("click");
  fixture.client.reset({ focus: false });

  const dropFiles = [namedPdf("three.pdf"), namedPdf("four.pdf"), namedPdf("five.pdf")];
  const event = await fixture.elements.dropTarget.emit("drop", {
    dataTransfer: { files: dropFiles },
  });
  assert.equal(event.defaultPrevented, true);
  assert.equal(fixture.conversionCalls.length, 1);
  await fixture.elements.ledger.children[1].children[0].emit("click");
  await fixture.elements.convert.emit("click");
  assert.deepEqual(fixture.conversionCalls.map((call) => call.files), [[pickerFiles[1]], [dropFiles[0], dropFiles[2]]]);
  fixture.elements.fileInput.files = [pickerFiles[0]];
  await fixture.elements.fileInput.emit("change");
  await fixture.elements.ledger.children[0].children[0].emit("click");
  assert.equal(fixture.elements.ledger.hidden, true);
  assert.equal(fixture.elements.convert.disabled, true);
});

test("picker clears promptly and ledger rendering retains only a filename snapshot", async () => {
  const pendingBatch = deferred();
  let nameReads = 0;
  const file = {
    size: 9,
    get name() {
      nameReads += 1;
      if (nameReads > 1) throw new Error("File metadata is no longer available");
      return "snapshot.pdf";
    },
  };
  const outputRecord = success("snapshot.pdf", "snapshot markdown");
  const fixture = clientFixture({
    convertPdfBatch: (_files, { onProgress }) => {
      onProgress({ index: 0, total: 1, status: "processing", page: 1, pageTotal: 1 });
      return pendingBatch.promise;
    },
  });
  fixture.elements.fileInput.value = "C:\\fakepath\\snapshot.pdf";
  fixture.elements.fileInput.files = [file];
  await fixture.elements.fileInput.emit("change");
  const pending = fixture.elements.convert.emit("click");
  assert.equal(fixture.elements.fileInput.value, "");
  assert.equal(nameReads, 1);

  pendingBatch.resolve(Object.freeze({
    files: Object.freeze([outputRecord]),
    outputs: Object.freeze([outputRecord]),
    failures: Object.freeze([]),
  }));
  await pending;
  assert.equal(nameReads, 1);
  assert.equal(fixture.elements.ledger.children[0].textContent, "snapshot.pdf · completed");
});

test("selection count failure blocks every ledger row before file reads", async () => {
  let reads = 0;
  const files = Array.from({ length: 21 }, (_, index) => ({
    name: `${index}.pdf`,
    size: 1,
    async arrayBuffer() {
      reads += 1;
      return new ArrayBuffer(1);
    },
  }));
  const fixture = clientFixture({
    convertPdfBatch: async (selected) => {
      assert.equal(selected.length, 21);
      throw new PdfToMarkdownError("pdf_count_limit");
    },
  });
  assert.equal(await fixture.process(files), false);
  assert.equal(reads, 0);
  assert.equal(fixture.elements.ledger.children.length, 21);
  assert.equal(fixture.elements.ledger.children.every((row) => /blocked/u.test(row.textContent)), true);
  assert.equal(fixture.elements.errorHeading.focusCalls, 1);
  assert.equal(fixture.elements.errorMessage.textContent, "Choose no more than 20 PDFs at a time.");
});

test("selection byte failure blocks every ledger row before file reads", async () => {
  let reads = 0;
  const files = [0, 1].map((index) => ({
    name: `large-${index}.pdf`,
    size: 140_000_000,
    async arrayBuffer() {
      reads += 1;
      return new ArrayBuffer(1);
    },
  }));
  const fixture = clientFixture({
    convertPdfBatch: async () => {
      throw new PdfToMarkdownError("pdf_batch_size_limit");
    },
  });
  assert.equal(await fixture.process(files), false);
  assert.equal(reads, 0);
  assert.equal(fixture.elements.ledger.children.every((row) => /blocked/u.test(row.textContent)), true);
  assert.equal(fixture.elements.errorHeading.focusCalls, 1);
  assert.equal(
    fixture.elements.errorMessage.textContent,
    "The selected PDFs are larger than the 250 MiB batch limit.",
  );
});

test("progress uses the upload index for duplicate objects and keeps shared status private", async () => {
  const duplicate = namedPdf("private-filename.pdf");
  const middle = namedPdf("middle.pdf");
  const snapshots = [];
  const fixture = clientFixture({
    convertPdfBatch: async (files, { onProgress }) => {
      onProgress({
        index: 2,
        total: 3,
        status: "processing",
        page: 4,
        pageTotal: 10,
      });
      snapshots.push(fixture.elements.ledger.children.map((row) => row.textContent));
      return batch(files);
    },
  });
  await fixture.process([duplicate, middle, duplicate]);
  assert.match(snapshots[0][0], /ready/u);
  assert.match(snapshots[0][2], /converting/u);
  assert.equal(
    fixture.elements.status.textHistory.includes("Converting PDF 3 of 3 · page 4 of 10."),
    true,
  );
  assert.equal(
    fixture.elements.status.textHistory.some((value) => /private-filename\.pdf|# private-filename/u.test(value)),
    false,
  );
});

test("shared status formats a second-file page update without filenames or Markdown", async () => {
  const fixture = clientFixture({
    convertPdfBatch: async (files, { onProgress }) => {
      onProgress({ index: 1, total: 3, status: "processing", page: 4, pageTotal: 10 });
      return batch(files);
    },
  });
  await fixture.process([namedPdf("one.pdf"), namedPdf("two.pdf"), namedPdf("three.pdf")]);
  assert.equal(
    fixture.elements.status.textHistory.includes("Converting PDF 2 of 3 · page 4 of 10."),
    true,
  );
  assert.equal(fixture.elements.status.textHistory.some((value) => /one\.pdf|# one/u.test(value)), false);
});

test("partial results keep upload-order failures between duplicate successful objects", async () => {
  const duplicateFile = namedPdf("duplicate.pdf");
  const sharedSuccess = success("duplicate.pdf", "same output");
  const failed = failure("bad.pdf", "password_pdf");
  const result = Object.freeze({
    files: Object.freeze([sharedSuccess, failed, sharedSuccess]),
    outputs: Object.freeze([sharedSuccess, sharedSuccess]),
    failures: Object.freeze([failed]),
  });
  const fixture = clientFixture({ convertPdfBatch: async () => result });
  await fixture.process([duplicateFile, namedPdf("bad.pdf"), duplicateFile]);
  assert.deepEqual(
    fixture.elements.ledger.children.map((row) => row.textContent),
    [
      "duplicate.pdf · completed",
      "bad.pdf · failed · Password-protected PDFs are not supported. Remove the password and try again.",
      "duplicate.pdf · completed",
    ],
  );
  assert.deepEqual(
    fixture.elements.resultFailureList.children.map((item) => item.textContent),
    ["bad.pdf: Password-protected PDFs are not supported. Remove the password and try again."],
  );
  assert.equal(fixture.elements.resultSelect.children.length, 2);
});

test("all failures expose no result or download", async () => {
  const failures = Object.freeze([
    failure("one.pdf", "invalid_pdf"),
    failure("two.pdf", "no_extractable_text"),
  ]);
  const fixture = clientFixture({
    convertPdfBatch: async () => Object.freeze({ files: failures, outputs: Object.freeze([]), failures }),
  });
  assert.equal(await fixture.process([namedPdf("one.pdf"), namedPdf("two.pdf")]), false);
  assert.equal(fixture.elements.errorPanel.hidden, false);
  assert.equal(fixture.elements.errorHeading.focusCalls, 1);
  assert.equal(fixture.elements.resultPanel.hidden, true);
  assert.equal(fixture.elements.download.disabled, true);
  assert.equal(fixture.elements.downloadAnchor.href, "");
  assert.equal(fixture.elements.downloadAnchor.clickCalls, 0);
});

test("result selection saves edits and restores the selected summary and warnings", async () => {
  const first = success("one.pdf", "first", {
    summary: summary(2, 20),
    warnings: Object.freeze(["First warning."]),
  });
  const second = success("two.pdf", "second", {
    summary: summary(5, 50),
    warnings: Object.freeze(["Second warning."]),
  });
  const fixture = clientFixture({
    convertPdfBatch: async () => Object.freeze({
      files: Object.freeze([first, second]),
      outputs: Object.freeze([first, second]),
      failures: Object.freeze([]),
    }),
  });
  await fixture.process([namedPdf("one.pdf"), namedPdf("two.pdf")]);
  assert.equal(fixture.elements.output.value, "first");
  assert.equal(fixture.elements.resultSelectWrap.hidden, false);

  fixture.elements.output.value = "edited first";
  fixture.elements.resultSelect.value = "1";
  await fixture.elements.resultSelect.emit("change");
  assert.equal(fixture.elements.output.value, "second");
  assert.equal(fixture.elements.summary.pages.textContent, "5");
  assert.equal(fixture.elements.warnings.children[0].textContent, "Second warning.");

  fixture.elements.output.value = "edited second";
  fixture.elements.resultSelect.value = "0";
  await fixture.elements.resultSelect.emit("change");
  assert.equal(fixture.elements.output.value, "edited first");
  assert.equal(fixture.elements.summary.pages.textContent, "2");
  assert.equal(fixture.elements.warnings.children[0].textContent, "First warning.");
});

test("selector disambiguates only case-insensitive duplicate labels without changing edits or ZIP order", async () => {
  const first = success("paper.pdf", "first");
  const second = success("PAPER.pdf", "second");
  const unique = success("notes.pdf", "third");
  const fixture = clientFixture({
    convertPdfBatch: async () => Object.freeze({
      files: Object.freeze([first, second, unique]),
      outputs: Object.freeze([first, second, unique]),
      failures: Object.freeze([]),
    }),
  });

  await fixture.process([namedPdf("paper.pdf"), namedPdf("PAPER.pdf"), namedPdf("notes.pdf")]);
  assert.deepEqual(
    fixture.elements.resultSelect.children.map((option) => option.textContent),
    ["paper.pdf (1 of 2)", "PAPER.pdf (2 of 2)", "notes.pdf"],
  );

  fixture.elements.output.value = "edited first";
  fixture.elements.resultSelect.value = "1";
  await fixture.elements.resultSelect.emit("change");
  fixture.elements.output.value = "edited second";
  fixture.elements.resultSelect.value = "0";
  await fixture.elements.resultSelect.emit("change");
  assert.equal(fixture.elements.output.value, "edited first");

  assert.equal(await fixture.client.download(), true);
  assert.deepEqual(
    fixture.downloadCalls[0].outputs.map((entry) => [entry.sourceFilename, entry.markdown]),
    [
      ["paper.pdf", "edited first"],
      ["PAPER.pdf", "edited second"],
      ["notes.pdf", "third"],
    ],
  );
});

test("selector keeps a unique literal ordinal label while avoiding synthesized collisions", async () => {
  const first = success("paper.pdf", "first");
  const second = success("PAPER.pdf", "second");
  const literal = success("paper.pdf (1 of 2)", "literal");
  const fixture = clientFixture({
    convertPdfBatch: async () => Object.freeze({
      files: Object.freeze([first, second, literal]),
      outputs: Object.freeze([first, second, literal]),
      failures: Object.freeze([]),
    }),
  });

  await fixture.process([
    namedPdf("paper.pdf"),
    namedPdf("PAPER.pdf"),
    namedPdf("paper.pdf (1 of 2)"),
  ]);
  const labels = fixture.elements.resultSelect.children.map((option) => option.textContent);

  assert.equal(labels[2], "paper.pdf (1 of 2)");
  assert.equal(new Set(labels.map((label) => label.toLocaleLowerCase("en-US"))).size, 3);
});

test("copy writes only the selected latest Markdown", async () => {
  const fixture = clientFixture();
  await fixture.process([namedPdf("one.pdf"), namedPdf("two.pdf")]);
  fixture.elements.resultSelect.value = "1";
  await fixture.elements.resultSelect.emit("change");
  fixture.elements.output.value = "selected edit";
  assert.equal(await fixture.client.copy(), true);
  assert.deepEqual(fixture.clipboard, ["selected edit"]);
  assert.equal(fixture.elements.copyStatus.textContent, "Copied Markdown.");
});

test("Download packages every current edit and replaces one clicked Blob URL", async () => {
  const fixture = clientFixture();
  await fixture.process([namedPdf("one.pdf"), namedPdf("two.pdf")]);
  fixture.elements.output.value = "edited one";
  await fixture.elements.output.emit("input");
  fixture.elements.resultSelect.value = "1";
  await fixture.elements.resultSelect.emit("change");
  fixture.elements.output.value = "edited two";

  assert.equal(await fixture.client.download(), true);
  assert.deepEqual(fixture.downloadCalls[0].outputs.map((entry) => entry.markdown), [
    "edited one",
    "edited two",
  ]);
  assert.equal(fixture.elements.downloadAnchor.href, "blob:download-1");
  assert.equal(fixture.elements.downloadAnchor.download, "pdfs-to-markdown.zip");
  assert.equal(fixture.elements.downloadAnchor.clickCalls, 1);
  assert.equal(fixture.elements.download.disabled, false);

  fixture.elements.output.value = "edited two again";
  assert.equal(await fixture.client.download(), true);
  assert.deepEqual(fixture.revoked, ["blob:download-1"]);
  assert.equal(fixture.elements.downloadAnchor.href, "blob:download-2");
  assert.equal(fixture.elements.downloadAnchor.clickCalls, 2);
});

test("Download failure is redacted without erasing selected edits", async () => {
  const fixture = clientFixture({
    buildPdfBatchDownload: async () => {
      throw new Error("SECRET archive path /Users/private");
    },
  });
  await fixture.process([namedPdf()]);
  fixture.elements.output.value = "keep this edit";
  assert.equal(await fixture.client.download(), false);
  assert.equal(fixture.elements.output.value, "keep this edit");
  assert.equal(fixture.elements.resultPanel.hidden, false);
  assert.equal(fixture.elements.download.disabled, false);
  assert.equal(
    fixture.elements.copyStatus.textContent,
    "Download could not be refreshed. Copy the Markdown instead.",
  );
  assert.doesNotMatch(fixture.elements.copyStatus.textContent, /SECRET|private/u);
});

test("Download announces fixed filename-free packaging status while pending", async () => {
  const pendingPackage = deferred();
  const fixture = clientFixture({
    buildPdfBatchDownload: () => pendingPackage.promise,
  });
  await fixture.process([namedPdf("private-name.pdf")]);
  fixture.elements.output.value = "private Markdown";
  await fixture.elements.output.emit("input");
  const pending = fixture.client.download();
  await Promise.resolve();
  assert.equal(fixture.elements.copyStatus.textContent, "Preparing download.");
  assert.doesNotMatch(fixture.elements.copyStatus.textContent, /private-name|private Markdown/u);
  fixture.client.reset({ focus: false });
  pendingPackage.resolve({ filename: "late.md", blob: new Blob(["late"]), format: "markdown" });
  assert.equal(await pending, false);
});

test("result selection without an edit preserves pending Download status", async () => {
  const pendingPackage = deferred();
  let signal;
  const fixture = clientFixture({
    buildPdfBatchDownload: (_outputs, options) => {
      signal = options.signal;
      return pendingPackage.promise;
    },
  });
  await fixture.process([namedPdf("one.pdf"), namedPdf("two.pdf")]);
  const pending = fixture.client.download();
  await Promise.resolve();

  fixture.elements.resultSelect.value = "1";
  await fixture.elements.resultSelect.emit("change");
  assert.equal(signal.aborted, false);
  assert.equal(fixture.elements.download.disabled, true);
  assert.equal(fixture.elements.copyStatus.textContent, "Preparing download.");

  fixture.client.reset({ focus: false });
  pendingPackage.resolve({ filename: "late.zip", blob: new Blob(["late"]), format: "zip" });
  assert.equal(await pending, false);
});

test("no-op textarea input preserves pending Download status", async () => {
  const pendingPackage = deferred();
  let signal;
  const fixture = clientFixture({
    buildPdfBatchDownload: (_outputs, options) => {
      signal = options.signal;
      return pendingPackage.promise;
    },
  });
  await fixture.process([namedPdf("paper.pdf")]);
  const pending = fixture.client.download();
  await Promise.resolve();

  await fixture.elements.output.emit("input");
  assert.equal(signal.aborted, false);
  assert.equal(fixture.elements.download.disabled, true);
  assert.equal(fixture.elements.copyStatus.textContent, "Preparing download.");

  fixture.client.reset({ focus: false });
  pendingPackage.resolve({ filename: "late.md", blob: new Blob(["late"]), format: "markdown" });
  assert.equal(await pending, false);
});

test("copy completion preserves pending Download status", async () => {
  const pendingPackage = deferred();
  const pendingCopyWrite = deferred();
  const fixture = clientFixture({
    buildPdfBatchDownload: () => pendingPackage.promise,
    clipboard: { writeText: () => pendingCopyWrite.promise },
  });
  await fixture.process([namedPdf("paper.pdf")]);
  const pendingDownload = fixture.client.download();
  await Promise.resolve();
  const pendingCopy = fixture.client.copy();
  pendingCopyWrite.resolve();

  assert.equal(await pendingCopy, true);
  assert.equal(fixture.elements.download.disabled, true);
  assert.equal(fixture.elements.copyStatus.textContent, "Preparing download.");

  fixture.client.reset({ focus: false });
  pendingPackage.resolve({ filename: "late.md", blob: new Blob(["late"]), format: "markdown" });
  assert.equal(await pendingDownload, false);
});

test("editing keeps stale packaging as a barrier until cleanup then packages the new edit", async () => {
  const stalePackage = deferred();
  const calls = [];
  const fixture = clientFixture({
    buildPdfBatchDownload: async (outputs, options) => {
      calls.push({ outputs, options });
      if (calls.length === 1) return stalePackage.promise;
      return { filename: outputs[0].filename, blob: new Blob([outputs[0].markdown]), format: "markdown" };
    },
  });
  await fixture.process([namedPdf("paper.pdf")]);
  const staleDownload = fixture.client.download();
  await Promise.resolve();

  fixture.elements.output.value = "new edit";
  await fixture.elements.output.emit("input");
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(fixture.elements.download.disabled, true);
  assert.equal(fixture.elements.downloadAnchor.clickCalls, 0);

  assert.equal(await fixture.client.download(), false);
  assert.equal(calls.length, 1);

  stalePackage.resolve({ filename: "stale.md", blob: new Blob(["stale"]), format: "markdown" });
  assert.equal(await staleDownload, false);
  assert.equal(fixture.elements.download.disabled, false);
  assert.equal(fixture.elements.downloadAnchor.clickCalls, 0);
  assert.equal(fixture.created.length, 0);

  assert.equal(await fixture.client.download(), true);
  assert.equal(calls[1].outputs[0].markdown, "new edit");
  assert.equal(fixture.elements.downloadAnchor.clickCalls, 1);
  assert.equal(fixture.created.length, 1);
});

test("Download button labels direct Markdown and ZIP outcomes", async () => {
  const fixture = clientFixture();
  await fixture.process([namedPdf("one.pdf")]);
  assert.equal(fixture.elements.download.textContent, "Download .md");
  await fixture.process([namedPdf("one.pdf"), namedPdf("two.pdf")]);
  assert.equal(fixture.elements.download.textContent, "Download ZIP");
});

test("cancel aborts conversion, clears the batch, and suppresses stale completion", async () => {
  const pendingBatch = deferred();
  let signal;
  const fixture = clientFixture({
    convertPdfBatch: (_files, options) => {
      signal = options.signal;
      return pendingBatch.promise;
    },
  });
  const pending = fixture.process([namedPdf("late.pdf")]);
  await Promise.resolve();
  await fixture.elements.cancel.emit("click");
  assert.equal(signal.aborted, true);
  pendingBatch.resolve(batch([namedPdf("late.pdf")]));
  assert.equal(await pending, false);
  assert.equal(fixture.elements.ledger.hidden, true);
  assert.equal(fixture.elements.ledger.children.length, 0);
  assert.equal(fixture.elements.resultPanel.hidden, true);
  assert.equal(fixture.elements.output.value, "");
});

test("a current conversion AbortError releases the busy state", async () => {
  const fixture = clientFixture({
    convertPdfBatch: async () => {
      throw new DOMException("cancelled parser detail", "AbortError");
    },
  });
  assert.equal(await fixture.process([namedPdf()]), false);
  assert.equal(fixture.client.busy, false);
  assert.equal(fixture.elements.fileInput.disabled, false);
  assert.equal(fixture.elements.progressPanel.hidden, true);
});

test("a current download AbortError restores the Download control", async () => {
  const fixture = clientFixture({
    buildPdfBatchDownload: async () => {
      throw new DOMException("cancelled archive detail", "AbortError");
    },
  });
  await fixture.process([namedPdf()]);
  assert.equal(await fixture.client.download(), false);
  assert.equal(fixture.elements.download.disabled, false);
  assert.equal(fixture.elements.copyStatus.textContent, "");
});

test("reset aborts a pending download and revokes its previous URL", async () => {
  const pendingPackage = deferred();
  let signal;
  let packageCalls = 0;
  const fixture = clientFixture({
    buildPdfBatchDownload: async (outputs, options) => {
      packageCalls += 1;
      if (packageCalls === 1) {
        return { filename: outputs[0].filename, blob: new Blob([outputs[0].markdown]), format: "markdown" };
      }
      signal = options.signal;
      return pendingPackage.promise;
    },
  });
  await fixture.process([namedPdf("pending.pdf")]);
  await fixture.client.download();
  const pending = fixture.client.download();
  await Promise.resolve();
  fixture.client.reset({ focus: false });
  assert.equal(signal.aborted, true);
  pendingPackage.resolve({ filename: "late.md", blob: new Blob(["late"]), format: "markdown" });
  assert.equal(await pending, false);
  assert.equal(fixture.created.length, 1);
  assert.equal(fixture.elements.ledger.hidden, true);
  assert.deepEqual(fixture.revoked, ["blob:download-1"]);
});

test("replacement aborts stale download work and renders only the new selection", async () => {
  const pendingPackage = deferred();
  let downloadSignal;
  let conversions = 0;
  let packageCalls = 0;
  const fixture = clientFixture({
    convertPdfBatch: async (files) => {
      conversions += 1;
      return batch(files);
    },
    buildPdfBatchDownload: (outputs, options) => {
      packageCalls += 1;
      if (packageCalls === 1) {
        downloadSignal = options.signal;
        return pendingPackage.promise;
      }
      return { filename: outputs[0].filename, blob: new Blob([outputs[0].markdown]), format: "markdown" };
    },
  });
  await fixture.process([namedPdf("old.pdf")]);
  const pending = fixture.client.download();
  await Promise.resolve();
  await fixture.process([namedPdf("new.pdf")]);
  assert.equal(downloadSignal.aborted, true);
  assert.equal(fixture.elements.download.disabled, true);
  assert.equal(await fixture.client.download(), false);
  assert.equal(packageCalls, 1);
  pendingPackage.resolve({ filename: "old.md", blob: new Blob(["old"]), format: "markdown" });
  assert.equal(await pending, false);
  assert.equal(fixture.elements.download.disabled, false);
  assert.equal(await fixture.client.download(), true);
  assert.equal(packageCalls, 2);
  assert.equal(conversions, 2);
  assert.equal(fixture.created.length, 1);
  assert.equal(fixture.elements.ledger.children[0].textContent, "new.pdf · completed");
  assert.equal(fixture.elements.output.value, "# new.pdf");
});

test("page exit aborts work, revokes URLs, and clears ledger and results", async () => {
  const pendingPackage = deferred();
  let downloadSignal;
  let packageCalls = 0;
  const fixture = clientFixture({
    buildPdfBatchDownload: async (outputs, options) => {
      packageCalls += 1;
      if (packageCalls === 1) {
        return { filename: outputs[0].filename, blob: new Blob([outputs[0].markdown]), format: "markdown" };
      }
      downloadSignal = options.signal;
      return pendingPackage.promise;
    },
  });
  await fixture.process([namedPdf()]);
  await fixture.client.download();
  const pending = fixture.client.download();
  await Promise.resolve();
  fixture.beforeUnload[0]();
  assert.equal(downloadSignal.aborted, true);
  assert.deepEqual(fixture.revoked, ["blob:download-1"]);
  assert.equal(fixture.elements.ledger.hidden, true);
  assert.equal(fixture.elements.resultPanel.hidden, true);
  pendingPackage.resolve({ filename: "late.md", blob: new Blob(["late"]), format: "markdown" });
  assert.equal(await pending, false);
  assert.equal(fixture.created.length, 1);
});

test("a single result remains editable with a hidden selector and direct md download", async () => {
  const fixture = clientFixture();
  await fixture.client.processFile(namedPdf("solo.pdf"));
  assert.equal(fixture.elements.resultSelectWrap.hidden, true);
  assert.equal(fixture.elements.resultSelect.children.length, 1);
  fixture.elements.output.value = "solo edit";
  await fixture.elements.output.emit("input");
  assert.equal(await fixture.client.download(), true);
  assert.deepEqual(fixture.downloadCalls[0].outputs.map((entry) => entry.markdown), ["solo edit"]);
  assert.equal(fixture.elements.downloadAnchor.download, "solo.md");
  assert.equal(fixture.elements.downloadAnchor.clickCalls, 1);
});

test("client source has no storage, network, logging, or HTML-string sinks", async () => {
  const source = await readFile(
    new URL("../../src/lib/pdf-to-markdown/client.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|indexedDB|serviceWorker|caches\.|document\.cookie/iu,
  );
  assert.doesNotMatch(
    source,
    /fetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|console\.(?:log|info|warn|error)/u,
  );
  assert.doesNotMatch(source, /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML/u);
  assert.match(source, /textContent/u);
  assert.match(source, /replaceChildren/u);
});
