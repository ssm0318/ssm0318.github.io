import assert from "node:assert/strict";
import test from "node:test";

import { createChangeMarkerController } from "../../src/lib/latex-change-marker/controller.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function sourceFixture(name, id = name.replace(/\.zip$/iu, "")) {
  return Object.freeze({
    blob: `${id}-blob`,
    configuredRoot: "",
    inputType: "zip",
    name,
  });
}

function consolidated(id, root = `${id}.tex`) {
  return Object.freeze({
    mainTex: `${id} consolidated text.`,
    referencesBib: `@misc{${id}}\n`,
    attachments: new Map([[`attachments/${id}.txt`, new Uint8Array([id.length])]]),
    summary: Object.freeze({ root, sourceFileCount: 2 }),
    warnings: Object.freeze([]),
  });
}

function reviewFixture() {
  return Object.freeze({
    changes: Object.freeze([
      Object.freeze({
        id: "change-0001",
        autoCategory: "minor",
        category: "minor",
        phraseRange: Object.freeze({ start: 0, end: 7 }),
        sentenceRange: Object.freeze({ start: 0, end: 12 }),
        excerpt: "changed",
        flags: Object.freeze({}),
      }),
      Object.freeze({
        id: "change-0002",
        autoCategory: "substantial",
        category: "substantial",
        phraseRange: Object.freeze({ start: 13, end: 20 }),
        sentenceRange: Object.freeze({ start: 13, end: 24 }),
        excerpt: "new text",
        flags: Object.freeze({}),
      }),
    ]),
    stats: Object.freeze({ total: 2, minor: 1, substantial: 1 }),
    warnings: Object.freeze([]),
  });
}

function harness(overrides = {}) {
  const messages = [];
  const calls = [];
  const archives = new Map([
    ["original-blob", { id: "original", entries: new Map([["original.tex", {}]]) }],
    ["revised-blob", { id: "revised", entries: new Map([["revised.tex", {}]]) }],
    ["new-original-blob", { id: "new-original", entries: new Map([["new-original.tex", {}]]) }],
    ["new-revised-blob", { id: "new-revised", entries: new Map([["new-revised.tex", {}]]) }],
  ]);
  const review = reviewFixture();
  const dependencies = {
    postMessage(message) {
      messages.push(message);
    },
    async readArchive(blob) {
      calls.push(`read:${blob}`);
      return archives.get(blob) ?? { id: String(blob), entries: new Map([["main.tex", {}]]) };
    },
    async detectRoot(archive, configuredRoot) {
      calls.push(`detect:${archive.id}:${configuredRoot ?? ""}`);
      return {
        status: "selected",
        root: configuredRoot || `${archive.id}.tex`,
        reason: configuredRoot ? "configured" : "detected",
        candidates: [],
      };
    },
    async consolidate({ archive, root, onProgress }) {
      calls.push(`consolidate:${archive.id}:${root}`);
      onProgress?.({ phase: "source", path: "private/source.tex" });
      return consolidated(archive.id, root);
    },
    compare(originalTex, revisedTex) {
      calls.push(`compare:${originalTex}:${revisedTex}`);
      return review;
    },
    createMarked({ revised, review: receivedReview, overrides: receivedOverrides, colorMode }) {
      calls.push(`mark:${colorMode}:${receivedOverrides.size}`);
      assert.strictEqual(receivedReview, review);
      return Object.freeze({
        ...revised,
        mainTex: `${revised.mainTex}\n% marked ${colorMode}`,
        summary: Object.freeze({ ...revised.summary, changeMarker: { colorMode } }),
      });
    },
    async writeArchive(result) {
      calls.push(`write:${result.mainTex.includes("% marked")}`);
      return new Blob(["marked zip"], { type: "application/zip" });
    },
    ...overrides,
  };
  return {
    calls,
    controller: createChangeMarkerController(dependencies),
    messages,
    review,
  };
}

async function startReady(controller, revisedName = "Revised Draft.zip") {
  await controller.handleMessage({
    type: "start",
    original: sourceFixture("Original.zip", "original"),
    revised: sourceFixture(revisedName, "revised"),
  });
}

test("controller processes Original then Revised and generates a sanitized marked archive", async () => {
  const { calls, controller, messages } = harness();
  await startReady(controller, "Révised / Draft (final).ZIP");

  assert.equal(messages[0].type, "progress");
  assert.equal(messages[0].side, "original");
  assert.deepEqual(calls.slice(0, 6), [
    "read:original-blob",
    "detect:original:",
    "consolidate:original:original.tex",
    "read:revised-blob",
    "detect:revised:",
    "consolidate:revised:revised.tex",
  ]);
  const ready = messages.at(-1);
  assert.equal(ready.type, "review-ready");
  assert.equal(ready.changes.length, 2);
  assert.equal(ready.original.root, "original.tex");
  assert.equal(ready.revised.root, "revised.tex");
  assert.doesNotMatch(JSON.stringify(messages), /private\/source/u);

  await controller.handleMessage({
    type: "generate",
    overrides: new Map([
      ["change-0001", "ignore"],
      ["change-0002", "minor"],
    ]),
    colorMode: "one",
  });

  const completed = messages.at(-1);
  assert.equal(completed.type, "complete");
  assert.ok(completed.archive instanceof Blob);
  assert.equal(completed.filename, "Revised-Draft-final-marked.zip");
  assert.equal(calls.includes("mark:one:2"), true);
  assert.equal(calls.includes("write:true"), true);

  await controller.handleMessage({ type: "generate", overrides: new Map() });
  assert.equal(messages.at(-1).type, "error");
  assert.equal(messages.at(-1).error.code, "no_review_ready");
});

test("controller applies one shared media mode to both consolidations", async () => {
  const mediaModes = [];
  const { controller } = harness({
    async consolidate({ archive, root, omitMedia }) {
      mediaModes.push([archive.id, omitMedia]);
      return consolidated(archive.id, root);
    },
  });

  await controller.handleMessage({
    type: "start",
    omitMedia: true,
    original: sourceFixture("Original.zip", "original"),
    revised: sourceFixture("Revised.zip", "revised"),
  });

  assert.deepEqual(mediaModes, [
    ["original", true],
    ["revised", true],
  ]);
});

test("completion preserves both project summaries and side-labelled warnings", async () => {
  const comparisonWarning = Object.freeze({
    code: "comparison_note",
    message: "Comparison note",
  });
  const { controller, messages } = harness({
    async consolidate({ archive, root }) {
      return Object.freeze({
        ...consolidated(archive.id, root),
        warnings: Object.freeze([
          Object.freeze({
            code: `${archive.id}_warning`,
            message: `${archive.id} note`,
          }),
        ]),
      });
    },
    compare() {
      return Object.freeze({
        ...reviewFixture(),
        warnings: Object.freeze([comparisonWarning]),
      });
    },
    createMarked({ revised, colorMode }) {
      return Object.freeze({
        ...revised,
        mainTex: `${revised.mainTex}\n% marked ${colorMode}`,
        summary: Object.freeze({
          ...revised.summary,
          changeMarker: { colorMode },
        }),
      });
    },
  });

  await startReady(controller);
  await controller.handleMessage({
    type: "generate",
    overrides: new Map(),
    colorMode: "two",
  });

  const completed = messages.at(-1);
  assert.equal(completed.type, "complete");
  assert.equal(completed.original.root, "original.tex");
  assert.equal(completed.original.summary.sourceFileCount, 2);
  assert.equal(completed.revised.root, "revised.tex");
  assert.equal(completed.revised.summary.sourceFileCount, 2);
  assert.deepEqual(
    completed.warnings.map(({ message }) => message),
    [
      "Original: original note",
      "Comparison: Comparison note",
      "Revised: revised note",
    ],
  );
});

test("normal project failures identify the active source without leaking details", async () => {
  for (const failingSide of ["original", "revised"]) {
    const { controller, messages } = harness({
      async readArchive(blob) {
        if (blob === `${failingSide}-blob`) {
          throw new Error(`private ${failingSide} source failed`);
        }
        return {
          id: "original",
          entries: new Map([["original.tex", {}]]),
        };
      },
    });

    await controller.handleMessage({
      type: "start",
      original: sourceFixture("Original.zip", "original"),
      revised: sourceFixture("Revised.zip", "revised"),
    });

    const failure = messages.at(-1);
    assert.equal(failure.type, "error");
    assert.equal(failure.side, failingSide);
    assert.doesNotMatch(JSON.stringify(failure), /private|source failed/iu);
  }
});

test("a Revised failure after choosing an Original root keeps the Revised side label", async () => {
  const { controller, messages } = harness({
    async readArchive(blob) {
      if (blob === "revised-blob") throw new Error("private revised failure");
      return {
        id: "original",
        entries: new Map([["original.tex", {}]]),
      };
    },
    async detectRoot(archive) {
      return {
        status: "choice",
        root: null,
        reason: "ambiguous",
        candidates: [`${archive.id}-a.tex`],
      };
    },
  });

  await controller.handleMessage({
    type: "start",
    original: sourceFixture("Original.zip", "original"),
    revised: sourceFixture("Revised.zip", "revised"),
  });
  await controller.handleMessage({
    type: "select-root",
    side: "original",
    root: "original-a.tex",
  });

  const failure = messages.at(-1);
  assert.equal(failure.type, "error");
  assert.equal(failure.side, "revised");
  assert.doesNotMatch(JSON.stringify(failure), /private revised failure/iu);
});

test("a comparison failure after choosing a root remains side-neutral", async () => {
  const { controller, messages } = harness({
    async detectRoot(archive) {
      if (archive.id === "original") {
        return {
          status: "choice",
          root: null,
          reason: "ambiguous",
          candidates: ["original-a.tex"],
        };
      }
      return {
        status: "selected",
        root: "revised.tex",
        reason: "detected",
        candidates: [],
      };
    },
    compare() {
      throw Object.assign(new Error("private comparison detail"), {
        name: "LatexChangeMarkerError",
        code: "comparison_operation_limit",
      });
    },
  });

  await controller.handleMessage({
    type: "start",
    original: sourceFixture("Original.zip", "original"),
    revised: sourceFixture("Revised.zip", "revised"),
  });
  await controller.handleMessage({
    type: "select-root",
    side: "original",
    root: "original-a.tex",
  });

  const failure = messages.at(-1);
  assert.equal(failure.type, "error");
  assert.equal("side" in failure, false);
  assert.equal(failure.error.code, "comparison_operation_limit");
});

test("root choices are side-labelled and resume Original before inspecting Revised", async () => {
  const { calls, controller, messages } = harness({
    async detectRoot(archive) {
      calls.push(`detect:${archive.id}`);
      return {
        status: "choice",
        root: null,
        reason: "ambiguous",
        candidates: [`${archive.id}-a.tex`, `${archive.id}-b.tex`],
      };
    },
  });

  await controller.handleMessage({
    type: "start",
    original: sourceFixture("Original.zip", "original"),
    revised: sourceFixture("Revised.zip", "revised"),
  });
  assert.deepEqual(messages.at(-1), {
    type: "root-choice",
    side: "original",
    candidates: ["original-a.tex", "original-b.tex"],
  });
  assert.equal(calls.some((call) => call.includes("revised")), false);

  await controller.handleMessage({
    type: "select-root",
    side: "original",
    root: "original-b.tex",
  });
  assert.deepEqual(messages.at(-1), {
    type: "root-choice",
    side: "revised",
    candidates: ["revised-a.tex", "revised-b.tex"],
  });
  assert.ok(
    calls.indexOf("consolidate:original:original-b.tex") <
      calls.indexOf("read:revised-blob"),
  );

  await controller.handleMessage({
    type: "select-root",
    side: "revised",
    root: "revised-a.tex",
  });
  assert.equal(messages.at(-1).type, "review-ready");
  assert.equal(messages.at(-1).original.rootReason, "selected-by-user");
  assert.equal(messages.at(-1).revised.rootReason, "selected-by-user");
});

test("invalid root sides and candidates clear the retained choice safely", async () => {
  for (const selection of [
    { side: "revised", root: "original-a.tex" },
    { side: "original", root: "not-a-candidate.tex" },
  ]) {
    const { controller, messages } = harness({
      async detectRoot() {
        return {
          status: "choice",
          root: null,
          reason: "ambiguous",
          candidates: ["original-a.tex", "original-b.tex"],
        };
      },
    });
    await controller.handleMessage({
      type: "start",
      original: sourceFixture("Original.zip", "original"),
      revised: sourceFixture("Revised.zip", "revised"),
    });
    await controller.handleMessage({ type: "select-root", ...selection });
    assert.equal(messages.at(-1).type, "error");
    assert.equal(messages.at(-1).error.code, "invalid_root_choice");
    assert.doesNotMatch(JSON.stringify(messages.at(-1)), /not-a-candidate|original-a/u);
  }
});

test("duplicate root selections share the in-flight resume", async () => {
  const consolidation = deferred();
  let consolidationCalls = 0;
  const { controller, messages } = harness({
    async detectRoot(archive) {
      return {
        status: archive.id === "original" ? "choice" : "selected",
        root: archive.id === "original" ? null : "revised.tex",
        reason: "detected",
        candidates: archive.id === "original" ? ["original-a.tex"] : [],
      };
    },
    async consolidate({ archive, root }) {
      consolidationCalls += 1;
      if (archive.id === "original") return consolidation.promise;
      return consolidated(archive.id, root);
    },
  });
  await controller.handleMessage({
    type: "start",
    original: sourceFixture("Original.zip", "original"),
    revised: sourceFixture("Revised.zip", "revised"),
  });
  const first = controller.handleMessage({
    type: "select-root",
    side: "original",
    root: "original-a.tex",
  });
  await Promise.resolve();
  const duplicate = controller.handleMessage({
    type: "select-root",
    side: "original",
    root: "original-a.tex",
  });
  consolidation.resolve(consolidated("original", "original-a.tex"));
  await Promise.all([first, duplicate]);

  assert.equal(consolidationCalls, 2);
  assert.equal(messages.filter(({ type }) => type === "review-ready").length, 1);
  assert.equal(messages.filter(({ type }) => type === "error").length, 0);
});

test("an invalid replacement start clears prior state and emits a redacted error", async () => {
  const { controller, messages } = harness();
  await startReady(controller);
  await controller.handleMessage({
    type: "start",
    original: sourceFixture("Original.zip", "original"),
  });
  assert.equal(messages.at(-1).type, "error");
  assert.equal(messages.at(-1).error.code, "invalid_start_sources");

  await controller.handleMessage({
    type: "select-root",
    side: "https://www.overleaf.com/read/secret",
    root: "secret.tex",
  });
  assert.equal(messages.at(-1).error.code, "no_pending_root_choice");
  assert.doesNotMatch(JSON.stringify(messages.at(-1)), /overleaf|secret/iu);
});

test("reset suppresses stale archive results and discards pending root choices", async () => {
  const archiveRead = deferred();
  const { controller, messages } = harness({
    readArchive() {
      return archiveRead.promise;
    },
  });
  const processing = controller.handleMessage({
    type: "start",
    original: sourceFixture("Original.zip", "original"),
    revised: sourceFixture("Revised.zip", "revised"),
  });
  await Promise.resolve();
  await controller.handleMessage({ type: "reset" });
  archiveRead.resolve({ id: "late", entries: new Map([["late.tex", {}]]) });
  await processing;
  assert.equal(messages.some(({ type }) => type === "review-ready"), false);
  assert.equal(messages.some(({ type }) => type === "error"), false);

  await controller.handleMessage({ type: "select-root", side: "original", root: "late.tex" });
  assert.equal(messages.at(-1).error.code, "no_pending_root_choice");
});

test("an older rejection cannot clear or error a newer completed review", async () => {
  const oldRead = deferred();
  const { controller, messages } = harness({
    async readArchive(blob) {
      if (blob === "old-original-blob") return oldRead.promise;
      const id = String(blob).replace(/-blob$/u, "");
      return { id, entries: new Map([[`${id}.tex`, {}]]) };
    },
  });
  const old = controller.handleMessage({
    type: "start",
    original: sourceFixture("Old Original.zip", "old-original"),
    revised: sourceFixture("Old Revised.zip", "old-revised"),
  });
  await Promise.resolve();
  await controller.handleMessage({
    type: "start",
    original: sourceFixture("New Original.zip", "new-original"),
    revised: sourceFixture("New Revised.zip", "new-revised"),
  });
  oldRead.reject(new Error("old private source failed"));
  await old;

  assert.equal(messages.filter(({ type }) => type === "review-ready").length, 1);
  assert.equal(messages.filter(({ type }) => type === "error").length, 0);
});

test("comparison-limit and unknown errors are serialized without source details", async () => {
  for (const error of [
    Object.assign(new Error("https://www.overleaf.com/read/secret source excerpt"), {
      name: "LatexChangeMarkerError",
      code: "comparison_operation_limit",
    }),
    new Error("https://www.overleaf.com/read/secret source excerpt"),
  ]) {
    const { controller, messages } = harness({
      compare() {
        throw error;
      },
    });
    await startReady(controller);
    const failure = messages.at(-1);
    assert.equal(failure.type, "error");
    assert.deepEqual(Object.keys(failure.error).sort(), ["code", "message", "name"]);
    assert.doesNotMatch(JSON.stringify(failure), /overleaf|secret|excerpt|stack|cause/iu);
  }
});

test("generation rejects unknown override IDs, categories, and color modes before marking", async () => {
  for (const generate of [
    { overrides: new Map([["change-9999", "minor"]]), colorMode: "two" },
    { overrides: new Map([["change-0001", "surprise"]]), colorMode: "two" },
    { overrides: new Map(), colorMode: "rainbow" },
  ]) {
    let markCalls = 0;
    const { controller, messages } = harness({
      createMarked() {
        markCalls += 1;
        throw new Error("should not mark");
      },
    });
    await startReady(controller);
    await controller.handleMessage({ type: "generate", ...generate });
    assert.equal(messages.at(-1).type, "error");
    assert.match(messages.at(-1).error.code, /invalid_(?:change_override|color_mode)/u);
    assert.equal(markCalls, 0);
  }
});

test("reset during generation suppresses stale completion and clears retained projects", async () => {
  const archiveWrite = deferred();
  const { controller, messages } = harness({
    writeArchive() {
      return archiveWrite.promise;
    },
  });
  await startReady(controller);
  const generation = controller.handleMessage({
    type: "generate",
    overrides: new Map(),
    colorMode: "two",
  });
  await Promise.resolve();
  await controller.handleMessage({ type: "reset" });
  archiveWrite.resolve(new Blob(["late"], { type: "application/zip" }));
  await generation;

  assert.equal(messages.some(({ type }) => type === "complete"), false);
  await controller.handleMessage({ type: "generate", overrides: new Map() });
  assert.equal(messages.at(-1).error.code, "no_review_ready");
});
