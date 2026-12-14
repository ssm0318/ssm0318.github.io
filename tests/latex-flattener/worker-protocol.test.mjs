import assert from "node:assert/strict";
import test from "node:test";

import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js";

import { readProjectArchive } from "../../src/lib/latex-flattener/archive.mjs";
import {
  clearSourceInputs,
  createClientRunLifecycle,
  focusTransitionHeading,
  normalizePublicOverleafViewUrl,
  relayFailureMessage,
  remainsEnabledWhileBusy,
} from "../../src/lib/latex-flattener/client.mjs";
import { createProcessorController } from "../../src/lib/latex-flattener/processor.worker.mjs";

async function makeZip(files) {
  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    useWebWorkers: false,
  });
  for (const [path, text] of Object.entries(files)) {
    await writer.add(path, new TextReader(text), { level: 0 });
  }
  return writer.close();
}

async function inspectZip(blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  const entries = await reader.getEntries();
  const text = new Map();
  for (const entry of entries) {
    if (!entry.directory) text.set(entry.filename, await entry.getData(new TextWriter()));
  }
  await reader.close();
  return { names: entries.map(({ filename }) => filename), text };
}

test("flattening recursively absorbs nested sections and tables while omitting media only", async () => {
  const source = await makeZip({
    "draft.tex": String.raw`\documentclass{article}
\usepackage{graphicx}
\usepackage{styles/local}
\begin{document}
\input{sections/results}
\bibliography{bib/first,bib/second}
\end{document}`,
    "sections/results.tex": String.raw`First result. \input{inserts/table}`,
    "inserts/table.tex": String.raw`\begin{tabular}{l}Revealed nested table \\ \end{tabular}
\includegraphics{figures/chart.png}`,
    "bib/first.bib": "@article{first, title={First}}",
    "bib/second.bib": "@article{second, title={Second}}",
    "styles/local.sty": String.raw`\ProvidesPackage{local}`,
    "figures/chart.png": "mock-media",
  });
  const { controller, messages } = harness();
  await controller.handleMessage({
    type: "process", source, name: "source.zip", outputTitle: "Review copy",
    outputMode: "flatten", renameMain: false, omitMedia: true,
  });
  const completed = messages.at(-1);
  assert.equal(completed.type, "complete");
  assert.equal(completed.summary.root, "draft.tex");
  assert.deepEqual(completed.summary.sourceFiles, ["draft.tex"]);
  assert.equal(completed.summary.attachmentsOmitted, 1);
  const output = await inspectZip(completed.archive);
  assert.deepEqual([...output.text.keys()].sort(), [
    "Review-copy/attachments/local.sty", "Review-copy/draft.tex", "Review-copy/references.bib",
  ]);
  const main = output.text.get("Review-copy/draft.tex");
  assert.match(main, /First result\./u);
  assert.match(main, /Revealed nested table/u);
  assert.match(main, /\\FlatTeXOmittedAttachment\{figures\/chart\.png\}/u);
  assert.doesNotMatch(main, /\\input\{(?:sections|inserts)\//u);
  assert.match(output.text.get("Review-copy/references.bib"), /first[\s\S]+second/u);
});

test("a checked title renames only the selected main file in either output mode", async () => {
  const source = await makeZip({
    "draft.tex": String.raw`\documentclass{article}\begin{document}\input{sections/a}\end{document}`,
    "sections/a.tex": "Section content.",
    "figures/chart.pdf": "mock-media",
  });
  for (const outputMode of ["flatten", "preserve"]) {
    const { controller, messages } = harness();
    await controller.handleMessage({
      type: "process", source, name: "source.zip", outputTitle: "Review copy",
      outputMode, renameMain: true,
    });
    const completed = messages.at(-1);
    assert.equal(completed.summary.root, "Review-copy.tex");
    const output = await inspectZip(completed.archive);
    assert.ok(output.text.has("Review-copy/Review-copy.tex"));
    assert.ok(!output.text.has("Review-copy/draft.tex"));
    assert.equal(output.text.has("Review-copy/sections/a.tex"), outputMode === "preserve");
    assert.equal(output.text.has("Review-copy/figures/chart.pdf"), outputMode === "preserve");
  }
});

test("an editable export never overwrites an existing file when renaming its selected root", async () => {
  const source = await makeZip({
    "main.tex": String.raw`\documentclass{article}\begin{document}Main\end{document}`,
    "review-copy.tex": "An unrelated draft.",
  });
  const { controller, messages } = harness();
  await controller.handleMessage({
    type: "process", source, name: "source.zip", outputTitle: "Review copy",
    outputMode: "preserve", renameMain: true,
  });
  const completed = messages.at(-1);
  const output = await inspectZip(completed.archive);
  assert.ok(output.text.has("Review-copy/main.tex"));
  assert.equal(output.text.get("Review-copy/review-copy.tex"), "An unrelated draft.");
  assert.ok(completed.warnings.some(({ code }) => code === "main_name_conflict"));
});

function harness(overrides = {}) {
  const messages = [];
  const controller = createProcessorController({
    postMessage(message) {
      messages.push(message);
    },
    ...overrides,
  });
  return { controller, messages };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function processedResult(root = "main.tex") {
  return {
    files: new Map([[root, new TextEncoder().encode(String.raw`\documentclass{article}\begin{document}Done\end{document}`)]]),
    summary: { root, sourceFiles: [root] },
    warnings: [],
  };
}

test("keeps root-choice cancellation available while busy and clears source inputs", () => {
  const ordinary = { hasAttribute: () => false };
  const cancel = { hasAttribute: () => false };
  const chooseRoot = { hasAttribute: () => false };
  const reset = { hasAttribute: (name) => name === "data-reset" };
  assert.equal(remainsEnabledWhileBusy(ordinary, cancel, chooseRoot), false);
  assert.equal(remainsEnabledWhileBusy(cancel, cancel, chooseRoot), true);
  assert.equal(remainsEnabledWhileBusy(chooseRoot, cancel, chooseRoot), true);
  assert.equal(remainsEnabledWhileBusy(reset, cancel, chooseRoot), true);

  const urlInput = { value: "https://www.overleaf.com/read/secret#secret" };
  const fileInput = { value: "source.zip" };
  const outputTitleInput = { value: "Revision for review" };
  clearSourceInputs(urlInput, fileInput, outputTitleInput);
  assert.equal(urlInput.value, "");
  assert.equal(fileInput.value, "");
  assert.equal(outputTitleInput.value, "");
});

test("allows one client source run and invalidates stale async work on cancel", () => {
  const lifecycle = createClientRunLifecycle();
  const relayRun = lifecycle.begin();
  assert.equal(typeof relayRun, "number");
  assert.equal(lifecycle.begin(), null);
  assert.equal(lifecycle.isCurrent(relayRun), true);

  lifecycle.cancel();
  const localRun = lifecycle.begin();
  assert.equal(typeof localRun, "number");
  assert.notEqual(localRun, relayRun);
  assert.equal(lifecycle.isCurrent(relayRun), false);
  assert.equal(lifecycle.finish(relayRun), false);
  assert.equal(lifecycle.busy, true);
  assert.equal(lifecycle.isCurrent(localRun), true);
  assert.equal(lifecycle.finish(localRun), true);
  assert.equal(lifecycle.busy, false);
});

test("normalizes only the public Overleaf view-link contract", () => {
  const valid = "https://www.overleaf.com/read/invented_token#fake_hash_123";
  assert.equal(normalizePublicOverleafViewUrl(valid), valid);
  for (const value of [
    "https://www.overleaf.com/project/invented_token#fake_hash_123",
    "https://evil.test/read/invented_token#fake_hash_123",
    "http://www.overleaf.com/read/invented_token#fake_hash_123",
    "https://www.overleaf.com/read/invented_token",
    "https://www.overleaf.com/read/invented_token?download=1#fake_hash_123",
  ]) {
    assert.equal(normalizePublicOverleafViewUrl(value), null);
  }
});

test("maps every relay failure category to safe ZIP-upload guidance", () => {
  for (const code of [
    "invalid_request",
    "invalid_overleaf_url",
    "method_not_allowed",
    "origin_forbidden",
    "source_too_large",
    "unsupported_media_type",
    "upstream_failure",
    "unknown_future_code",
  ]) {
    const message = relayFailureMessage(
      {
        error: {
          code,
          message: "secret-token should never be rendered",
          requestId: "request-id",
        },
      },
      502,
    );
    assert.match(message, /(?:source )?ZIP/u);
    assert.match(message, /upload/u);
    assert.doesNotMatch(message, /secret-token|request-id/u);
  }
});

test("focuses a transition heading for an announced panel state", () => {
  let focusCalls = 0;
  const heading = {
    focus() {
      focusCalls += 1;
    },
  };
  assert.equal(focusTransitionHeading(heading), true);
  assert.equal(focusCalls, 1);
  assert.equal(focusTransitionHeading({}), false);
});

test("pauses for an ambiguous root and resumes against the retained archive", async () => {
  const source = await makeZip({
    "paper-a.tex": String.raw`\documentclass{article}\begin{document}Paper A\end{document}`,
    "paper-b.tex": String.raw`\documentclass{article}\begin{document}Paper B\end{document}`,
  });
  let archiveReads = 0;
  const { controller, messages } = harness({
    async readArchive(input) {
      archiveReads += 1;
      return readProjectArchive(input);
    },
  });

  await controller.handleMessage({
    type: "process",
    source,
    name: "ambiguous-project.zip",
    outputTitle: "Review copy: 2",
    configuredRoot: "",
    omitMedia: false,
  });

  assert.equal(messages.some(({ type }) => type === "complete"), false);
  assert.deepEqual(messages.at(-1), {
    type: "root-choice",
    candidates: ["paper-a.tex", "paper-b.tex"],
  });

  await controller.handleMessage({ type: "select-root", root: "paper-b.tex" });

  assert.equal(archiveReads, 1);
  assert.equal(source.size > 0, true);
  const completed = messages.find(({ type }) => type === "complete");
  assert.ok(completed?.archive instanceof Blob);
  assert.equal(completed.summary.root, "paper-b.tex");
  assert.equal(completed.rootReason, "selected-by-user");
  assert.equal(completed.filename, "Review-copy-2.zip");
  const output = await inspectZip(completed.archive);
  assert.deepEqual(output.names, [
    "Review-copy-2/",
    "Review-copy-2/paper-a.tex",
    "Review-copy-2/paper-b.tex",
  ]);
  assert.match(output.text.get("Review-copy-2/paper-b.tex"), /Paper B/u);
});

test("uses a configured root, emits stage progress, and packages exact output entries", async () => {
  const source = await makeZip({
    "root.tex": String.raw`\documentclass{article}\begin{document}\input{body}\end{document}`,
    "body.tex": "Body text",
    "unused.tex": "Not active",
  });
  const { controller, messages } = harness();

  await controller.handleMessage({
    type: "process",
    source,
    name: "Research Paper.zip",
    configuredRoot: "root.tex",
    omitMedia: false,
  });

  const stages = messages
    .filter(({ type }) => type === "progress")
    .map(({ stage }) => stage);
  assert.equal(stages.includes("inspection"), true);
  assert.equal(stages.includes("collection"), true);
  assert.equal(stages.includes("packaging"), true);
  const completed = messages.at(-1);
  assert.equal(completed.type, "complete");
  assert.equal(completed.rootReason, "configured");
  assert.equal(completed.filename, "Research-Paper.zip");
  const output = await inspectZip(completed.archive);
  assert.deepEqual(output.names, [
    "Research-Paper/",
    "Research-Paper/body.tex",
    "Research-Paper/root.tex",
    "Research-Paper/unused.tex",
  ]);
  assert.match(output.text.get("Research-Paper/body.tex"), /Body text/u);
  assert.match(output.text.get("Research-Paper/unused.tex"), /Not active/u);
});

test("falls back to the source project name when an output title has no usable characters", async () => {
  const source = await makeZip({
    "main.tex": String.raw`\documentclass{article}\begin{document}Done\end{document}`,
  });
  const { controller, messages } = harness();

  await controller.handleMessage({
    type: "process",
    source,
    name: "Research Paper.zip",
    outputTitle: " ../../ ",
    omitMedia: false,
  });

  const completed = messages.at(-1);
  assert.equal(completed.type, "complete");
  assert.equal(completed.filename, "Research-Paper.zip");
});

test("serializes processing errors without exposing a stack or cause", async () => {
  const { controller, messages } = harness();

  await controller.handleMessage({
    type: "process",
    source: new Blob(["not a zip"], { type: "application/zip" }),
    name: "broken.zip",
    omitMedia: false,
  });

  const failure = messages.at(-1);
  assert.equal(failure.type, "error");
  assert.deepEqual(Object.keys(failure.error).sort(), ["code", "message", "name"]);
  assert.equal(typeof failure.error.code, "string");
  assert.equal(failure.error.name, "LatexFlattenerDiagnostic");
  assert.doesNotMatch(JSON.stringify(failure), /\bstack\b|\bcause\b/u);
});

test("reset discards a pending root choice", async () => {
  const source = await makeZip({
    "one.tex": String.raw`\documentclass{article}\begin{document}One\end{document}`,
    "two.tex": String.raw`\documentclass{article}\begin{document}Two\end{document}`,
  });
  const { controller, messages } = harness();

  await controller.handleMessage({ type: "process", source, name: "pending.zip" });
  await controller.handleMessage({ type: "reset" });
  await controller.handleMessage({ type: "select-root", root: "one.tex" });

  assert.equal(messages.at(-1).type, "error");
  assert.equal(messages.at(-1).error.code, "no_pending_root_choice");
});

test("suppresses a stale archive-read rejection after reset", async () => {
  const archiveRead = deferred();
  const { controller, messages } = harness({
    readArchive() {
      return archiveRead.promise;
    },
  });

  const processing = controller.handleMessage({ type: "process", source: "old" });
  await Promise.resolve();
  await controller.handleMessage({ type: "reset" });
  archiveRead.reject(new Error("late archive failure"));
  await processing;

  assert.equal(messages.some(({ type }) => type === "error"), false);
  assert.equal(messages.some(({ type }) => type === "complete"), false);
});

test("does not let an older rejected process clear or error a newer completion", async () => {
  const oldArchiveRead = deferred();
  const archive = { entries: new Map([["main.tex", {}]]) };
  const { controller, messages } = harness({
    readArchive(source) {
      return source === "old" ? oldArchiveRead.promise : archive;
    },
    detectRoot: async () => ({
      status: "selected",
      root: "main.tex",
      reason: "main.tex",
      candidates: [],
    }),
    packageProject: async () => processedResult(),
    writeArchive: async () => new Blob(["new output"], { type: "application/zip" }),
  });

  const oldProcessing = controller.handleMessage({ type: "process", source: "old" });
  await Promise.resolve();
  await controller.handleMessage({ type: "process", source: "new", name: "new.zip" });
  oldArchiveRead.reject(new Error("old process rejected late"));
  await oldProcessing;

  assert.equal(messages.filter(({ type }) => type === "complete").length, 1);
  assert.equal(messages.filter(({ type }) => type === "error").length, 0);
  assert.equal(messages.at(-1).type, "complete");
  assert.equal(messages.at(-1).filename, "new.zip");
});

test("coalesces duplicate root selections into one completion", async () => {
  const consolidation = deferred();
  let consolidationCalls = 0;
  let archiveWrites = 0;
  const archive = { entries: new Map([["one.tex", {}], ["two.tex", {}]]) };
  const { controller, messages } = harness({
    readArchive: async () => archive,
    detectRoot: async () => ({
      status: "choice",
      root: null,
      reason: "ambiguous",
      candidates: ["one.tex", "two.tex"],
    }),
    packageProject() {
      consolidationCalls += 1;
      return consolidation.promise;
    },
    async writeArchive() {
      archiveWrites += 1;
      return new Blob(["output"], { type: "application/zip" });
    },
  });

  await controller.handleMessage({ type: "process", source: "project", name: "paper.zip" });
  const first = controller.handleMessage({ type: "select-root", root: "one.tex" });
  await Promise.resolve();
  const duplicate = controller.handleMessage({ type: "select-root", root: "one.tex" });
  consolidation.resolve(processedResult("one.tex"));
  await Promise.all([first, duplicate]);

  assert.equal(consolidationCalls, 1);
  assert.equal(archiveWrites, 1);
  assert.equal(messages.filter(({ type }) => type === "complete").length, 1);
  assert.equal(messages.filter(({ type }) => type === "error").length, 0);
});
