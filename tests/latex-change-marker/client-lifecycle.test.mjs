import assert from "node:assert/strict";
import test from "node:test";

import { createLatexChangeMarkerClient } from "../../src/lib/latex-change-marker/client.mjs";

function dataKey(name) {
  return name
    .slice(5)
    .replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());
}

function simpleMatches(element, selector) {
  let source = selector.trim();
  const checked = source.endsWith(":checked");
  if (checked) source = source.slice(0, -8);
  if (checked && !element.checked) return false;
  const tag = /^[a-z][a-z\d-]*/iu.exec(source)?.[0];
  if (tag && element.tagName !== tag.toLowerCase()) return false;
  for (const match of source.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/gu)) {
    const [, name, expected] = match;
    const actual = element.attributes.has(name)
      ? element.attributes.get(name)
      : element[name];
    if (actual === undefined || actual === null || actual === false) return false;
    if (expected !== undefined && String(actual) !== expected) return false;
  }
  return true;
}

function complexMatches(element, selector) {
  const parts = selector.trim().split(/\s+/u);
  if (!simpleMatches(element, parts.at(-1))) return false;
  let ancestor = element.parentElement;
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    while (ancestor && !simpleMatches(ancestor, parts[index])) {
      ancestor = ancestor.parentElement;
    }
    if (!ancestor) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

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
  constructor(tagName = "div", attributes = {}) {
    this.tagName = tagName.toLowerCase();
    this.attributes = new Map();
    this.dataset = {};
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.classList = new FakeClassList();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = "";
    this.files = [];
    this.textContent = "";
    for (const [name, value] of Object.entries(attributes)) {
      if (name === "hidden" || name === "checked" || name === "disabled") {
        this[name] = Boolean(value);
      } else if (name === "value" || name === "name" || name === "type") {
        this[name] = String(value);
        this.attributes.set(name, String(value));
      } else {
        this.setAttribute(name, value);
      }
    }
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    const normalized = String(value);
    this.attributes.set(name, normalized);
    if (name.startsWith("data-")) this.dataset[dataKey(name)] = normalized;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  matches(selector) {
    return simpleMatches(this, selector);
  }

  querySelectorAll(selector) {
    const selectors = selector.split(",").map((value) => value.trim());
    const matches = [];
    const visit = (element) => {
      for (const child of element.children) {
        if (selectors.some((value) => complexMatches(child, value))) {
          matches.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, properties = {}) {
    const event = {
      preventDefault() {},
      target: this,
      ...properties,
    };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  click() {
    this.dispatch("click");
  }

  focus() {
    const native = new Set(["a", "button", "input", "select", "textarea"]);
    const explicitTabIndex = this.tabIndex ?? this.attributes.get("tabindex");
    if (this.disabled || (!native.has(this.tagName) && explicitTabIndex === undefined)) {
      return;
    }
    for (let element = this; element; element = element.parentElement) {
      if (element.hidden) return;
    }
    globalThis.document.activeElement = this;
  }
}

class FakeWorker {
  constructor() {
    this.listeners = new Map();
    this.messages = [];
    this.terminated = false;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  postMessage(message) {
    this.messages.push(message);
  }

  emit(message) {
    for (const listener of this.listeners.get("message") ?? []) {
      listener({ data: message });
    }
  }

  terminate() {
    this.terminated = true;
  }
}

function element(tagName, attributes, ...children) {
  const value = new FakeElement(tagName, attributes);
  value.append(...children);
  return value;
}

function markerFixture() {
  const zipGuide = () => element("div", { "data-overleaf-zip-guide": "", hidden: true },
    element("button", { "data-open-overleaf": "" }));
  const original = element(
    "section",
    { "data-source-side": "original" },
    element("input", { "data-source-url": "" }),
    element("input", { "data-source-file": "" }),
    element("label", { "data-source-drop": "" }),
    element("p", { "data-relay-notice": "", hidden: true }),
    zipGuide(),
  );
  const revised = element(
    "section",
    { "data-source-side": "revised" },
    element("input", { "data-source-url": "" }),
    element("input", { "data-source-file": "" }),
    element("label", { "data-source-drop": "" }),
    element("p", { "data-relay-notice": "", hidden: true }),
    zipGuide(),
  );
  const progress = element(
    "section",
    { "data-progress-panel": "", hidden: true },
    element("p", { "data-status": "", tabindex: "-1" }),
    element("progress", { "data-progress": "" }),
    element("button", { "data-cancel": "", hidden: true }),
  );
  const rootPanel = element(
    "section",
    { "data-root-panel": "", hidden: true },
    element("h2", { tabindex: "-1" }),
    element("strong", { "data-root-side": "" }),
    element("fieldset", { "data-root-options": "" }),
    element("button", { "data-choose-root": "" }),
    element("button", { "data-reset": "" }),
  );
  const reviewPanel = element(
    "section",
    { "data-review-panel": "", hidden: true },
    element("h2", { tabindex: "-1" }),
    ...["total", "minor", "substantial", "ignored"].map((name) =>
      element("dd", { [`data-count-${name}`]: "" }),
    ),
    ...["all", "minor", "substantial", "ignore"].map((name) =>
      element("button", { "data-review-filter": name }),
    ),
    element("input", { name: "color-mode", value: "two", checked: true }),
    element("input", { name: "color-mode", value: "one" }),
    element("p", { "data-review-empty": "", hidden: true }),
    element(
      "div",
      { "data-review-warning-panel": "", hidden: true },
      element("ul", { "data-review-warnings": "" }),
    ),
    element("ol", { "data-review-list": "" }),
    element("button", { "data-show-more": "", hidden: true }),
    element("button", { "data-generate": "" }),
    element("button", { "data-reset": "" }),
  );
  const warningPanel = element(
    "div",
    { "data-warning-panel": "", hidden: true },
    element("ul", { "data-warnings": "" }),
  );
  const resultPanel = element(
    "section",
    { "data-result": "", hidden: true },
    element("h2", { tabindex: "-1" }),
    element("a", { "data-download": "" }),
    ...[
      "output",
      "original-root",
      "revised-root",
      "original-sources",
      "revised-sources",
      "color-mode",
      "minor",
      "substantial",
      "ignored",
      "unsafe",
      "attachments",
      "omitted",
    ].map((name) => element("dd", { [`data-summary-${name}`]: "" })),
    warningPanel,
    element("button", { "data-reset": "" }),
  );
  const errorPanel = element(
    "section",
    { "data-error": "", hidden: true },
    element("p", {}),
    element("button", { "data-reset": "" }),
  );
  const root = element(
    "main",
    { "data-relay-url": "https://relay.example.test" },
    original,
    revised,
    element("input", {
      name: "marker-media-mode",
      value: "include",
      checked: true,
    }),
    element("input", { name: "marker-media-mode", value: "omit" }),
    element("button", { "data-compare": "" }),
    progress,
    rootPanel,
    errorPanel,
    reviewPanel,
    resultPanel,
  );
  return { original, progress, resultPanel, reviewPanel, revised, root, rootPanel };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function deferred() {
  let reject;
  let resolve;
  const promise = new Promise((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, reject, resolve };
}

test("starts the view link and guest share link downloads before either archive is ready", async () => {
  const previousElement = globalThis.Element;
  const previousDocument = globalThis.document;
  globalThis.Element = FakeElement;
  globalThis.document = {
    activeElement: null,
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    createTextNode(text) {
      const node = new FakeElement("#text");
      node.textContent = String(text);
      return node;
    },
  };

  try {
    const fixture = markerFixture();
    const originalUrl = fixture.original.querySelector("[data-source-url]");
    const revisedUrl = fixture.revised.querySelector("[data-source-url]");
    const originalLoad = deferred();
    const revisedLoad = deferred();
    const starts = [];
    const workers = [];
    originalUrl.value = "https://www.overleaf.com/read/original#a7bee6";
    revisedUrl.value = "https://www.overleaf.com/project/0123456789abcdef01234567/share#0123456789abcdef0123456789abcdef0123456789abcdef";

    createLatexChangeMarkerClient(fixture.root, {
      loadOverleafSource({ value }) {
        const side = value.includes("original") ? "original" : "revised";
        starts.push(side);
        return side === "original" ? originalLoad.promise : revisedLoad.promise;
      },
      workerFactory() {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
    });

    fixture.root.querySelector("[data-compare]").click();
    await flush();
    assert.deepEqual(starts, ["original", "revised"]);
    assert.equal(workers.length, 0);

    revisedLoad.resolve({
      blob: new Blob(["revised"]),
      configuredRoot: "",
      name: "revised.zip",
    });
    await flush();
    assert.equal(workers.length, 0);

    originalLoad.resolve({
      blob: new Blob(["original"]),
      configuredRoot: "",
      name: "original.zip",
    });
    await flush();
    assert.equal(workers.length, 1);
    const start = workers[0].messages.find(({ type }) => type === "start");
    assert.equal(start.original.name, "original.zip");
    assert.equal(start.revised.name, "revised.zip");
  } finally {
    globalThis.Element = previousElement;
    globalThis.document = previousDocument;
  }
});

test("a revised login-only editor URL prompts for a ZIP before requesting either project", async () => {
  const previousElement = globalThis.Element;
  const previousDocument = globalThis.document;
  globalThis.Element = FakeElement;
  globalThis.document = { activeElement: null };
  try {
    const { root, original, revised } = markerFixture();
    const originalUrl = original.querySelector("[data-source-url]");
    const revisedUrl = revised.querySelector("[data-source-url]");
    const originalLoads = [];
    const workers = [];
    createLatexChangeMarkerClient(root, {
      async loadOverleafSource({ value }) {
        originalLoads.push(value);
        return { blob: new Blob(["original"]), name: "original.zip", configuredRoot: "" };
      },
      assertZipBlob: async () => {},
      workerFactory() {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
    });

    originalUrl.value = "https://www.overleaf.com/read/original#a7bee6";
    revisedUrl.value = "https://www.overleaf.com/project/0123456789abcdef01234567";
    root.querySelector("[data-compare]").click();
    await flush();
    assert.deepEqual(originalLoads, []);
    assert.equal(revised.querySelector("[data-overleaf-zip-guide]").hidden, false);
    assert.equal(globalThis.document.activeElement, revised.querySelector("[data-open-overleaf]"));

    const revisedZip = revised.querySelector("[data-source-file]");
    revisedZip.files = [new File(["revised"], "revised.zip")];
    revisedZip.dispatch("change");
    root.querySelector("[data-compare]").click();
    await flush();
    assert.deepEqual(originalLoads, [originalUrl.value]);
    assert.equal(revised.querySelector("[data-overleaf-zip-guide]").hidden, true);
    assert.equal(workers[0].messages.find(({ type }) => type === "start").revised.name, "revised.zip");
  } finally {
    globalThis.Element = previousElement;
    globalThis.document = previousDocument;
  }
});

test("real client lifecycle loads both sides, reviews, generates, releases, and cancels", async () => {
  const previousElement = globalThis.Element;
  const previousDocument = globalThis.document;
  globalThis.Element = FakeElement;
  globalThis.document = {
    activeElement: null,
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    createTextNode(text) {
      const node = new FakeElement("#text");
      node.textContent = String(text);
      return node;
    },
  };

  try {
    const fixture = markerFixture();
    const workers = [];
    const created = [];
    const revoked = [];
    const originalUrl = fixture.original.querySelector("[data-source-url]");
    const revisedUrl = fixture.revised.querySelector("[data-source-url]");
    originalUrl.value = "https://www.overleaf.com/read/original#a7bee6";
    revisedUrl.value = "https://www.overleaf.com/read/revised#630048";

    createLatexChangeMarkerClient(fixture.root, {
      createObjectURL(blob) {
        created.push(blob);
        return `blob:test-${created.length}`;
      },
      revokeObjectURL(value) {
        revoked.push(value);
      },
      async loadOverleafSource({ value }) {
        const side = value.includes("original") ? "original" : "revised";
        return {
          blob: new Blob([side]),
          configuredRoot: "",
          name: `${side}.zip`,
        };
      },
      workerFactory() {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
    });

    originalUrl.value = "";
    fixture.root.querySelector("[data-compare]").click();
    await flush();
    const validationError = fixture.root.querySelector("[data-error]");
    assert.equal(
      validationError.querySelector("p").textContent,
      "Original project: A link or ZIP is required.",
    );
    validationError.querySelector("button").click();
    originalUrl.value = "https://www.overleaf.com/read/original#a7bee6";
    revisedUrl.value = "https://www.overleaf.com/read/revised#630048";

    fixture.root.querySelector("[data-compare]").click();
    await flush();
    assert.equal(workers.length, 1);
    const start = workers[0].messages.find(({ type }) => type === "start");
    assert.equal(start.original.name, "original.zip");
    assert.equal(start.revised.name, "revised.zip");
    assert.equal(start.omitMedia, false);
    assert.equal(
      fixture.root.querySelector(
        'input[name="marker-media-mode"][value="include"]',
      ).disabled,
      true,
    );

    workers[0].emit({
      type: "root-choice",
      side: "original",
      candidates: ["paper/main.tex", "appendix.tex"],
    });
    assert.equal(fixture.rootPanel.hidden, false);
    assert.equal(
      fixture.rootPanel.querySelector("[data-root-side]").textContent,
      "Original project",
    );
    fixture.rootPanel.querySelector("[data-choose-root]").click();
    assert.strictEqual(
      globalThis.document.activeElement,
      fixture.progress.querySelector("[data-status]"),
    );
    assert.deepEqual(
      workers[0].messages.find(({ type }) => type === "select-root"),
      { type: "select-root", side: "original", root: "paper/main.tex" },
    );

    workers[0].emit({
      type: "review-ready",
      changes: [
        {
          id: "change-0001",
          autoCategory: "minor",
          category: "minor",
          excerpt: "A revised phrase.",
        },
        ...Array.from({ length: 100 }, (_value, index) => ({
          id: `change-${String(index + 2).padStart(4, "0")}`,
          autoCategory: "minor",
          category: "minor",
          excerpt: `Revised phrase ${index + 2}.`,
        })),
      ],
      original: { warnings: [{ message: "Original note" }] },
      revised: { warnings: [] },
      warnings: [{ message: "Comparison note" }],
    });
    assert.equal(fixture.reviewPanel.hidden, false);
    const reviewList = fixture.reviewPanel.querySelector("[data-review-list]");
    assert.equal(reviewList.children.length, 100);
    assert.equal(reviewList.querySelector("legend").textContent, "Classify Change 1");
    assert.equal(
      fixture.reviewPanel.querySelector("[data-review-warnings]").children.length,
      2,
    );
    const showMore = fixture.reviewPanel.querySelector("[data-show-more]");
    assert.equal(showMore.hidden, false);
    showMore.click();
    assert.equal(reviewList.children.length, 101);
    assert.equal(showMore.hidden, true);
    assert.equal(globalThis.document.activeElement.textContent, "Change 101");

    const substantial = reviewList.querySelector('input[value="substantial"]');
    substantial.checked = true;
    substantial.focus();
    substantial.dispatch("change");
    assert.strictEqual(globalThis.document.activeElement, substantial);

    const twoColor = fixture.root.querySelector('input[name="color-mode"][value="two"]');
    const oneColor = fixture.root.querySelector('input[name="color-mode"][value="one"]');
    twoColor.checked = false;
    oneColor.checked = true;
    fixture.reviewPanel.querySelector("[data-generate]").click();
    assert.strictEqual(
      globalThis.document.activeElement,
      fixture.progress.querySelector("[data-status]"),
    );
    const generate = workers[0].messages.find(({ type }) => type === "generate");
    assert.equal(generate.colorMode, "one");
    assert.equal(generate.overrides.get("change-0001"), "substantial");

    workers[0].emit({
      type: "complete",
      archive: new Blob(["marked"]),
      filename: "revised-marked.zip",
      original: { root: "paper/main.tex", summary: { sourceFileCount: 3 } },
      revised: { root: "main.tex", summary: { sourceFileCount: 4 } },
      summary: {
        attachmentsIncluded: 2,
        attachmentsOmitted: 0,
        changeMarker: {
          colorMode: "one",
          ignored: 0,
          minor: 0,
          substantial: 1,
          unsafeUnmarked: 0,
        },
      },
      warnings: [],
    });
    assert.equal(fixture.resultPanel.hidden, false);
    assert.equal(
      fixture.resultPanel.querySelector("[data-summary-original-root]").textContent,
      "paper/main.tex",
    );
    assert.equal(
      fixture.resultPanel.querySelector("[data-summary-color-mode]").textContent,
      "One color",
    );
    assert.equal(originalUrl.value, "");
    assert.equal(revisedUrl.value, "");
    assert.equal(created.length, 1);

    originalUrl.value = "https://www.overleaf.com/read/original#a7bee6";
    revisedUrl.value = "https://www.overleaf.com/read/revised#630048";
    const includeMedia = fixture.root.querySelector(
      'input[name="marker-media-mode"][value="include"]',
    );
    const omitMedia = fixture.root.querySelector(
      'input[name="marker-media-mode"][value="omit"]',
    );
    includeMedia.checked = false;
    omitMedia.checked = true;
    fixture.root.querySelector("[data-compare]").click();
    await flush();
    assert.deepEqual(revoked, ["blob:test-1"]);
    assert.equal(workers.length, 2);
    const replacement = workers[1].messages.find(({ type }) => type === "start");
    assert.equal(replacement.omitMedia, true);

    fixture.progress.querySelector("[data-cancel]").click();
    workers[1].emit({ type: "review-ready", changes: [] });
    assert.equal(fixture.reviewPanel.hidden, true);
    assert.equal(workers[1].terminated, true);
    assert.equal(originalUrl.value, "");
    assert.equal(revisedUrl.value, "");
    assert.equal(includeMedia.checked, true);
    assert.equal(twoColor.checked, true);
    assert.strictEqual(globalThis.document.activeElement, originalUrl);

    originalUrl.value = "https://www.overleaf.com/read/original#a7bee6";
    revisedUrl.value = "https://www.overleaf.com/read/revised#630048";
    fixture.root.querySelector("[data-compare]").click();
    await flush();
    assert.equal(workers.length, 3);
    workers[2].emit({
      type: "error",
      side: "revised",
      error: { message: "The archive could not be processed." },
    });
    const errorPanel = fixture.root.querySelector("[data-error]");
    assert.equal(errorPanel.hidden, false);
    assert.strictEqual(
      globalThis.document.activeElement,
      errorPanel.querySelector("button"),
    );
    errorPanel.querySelector("button").click();
    assert.strictEqual(globalThis.document.activeElement, originalUrl);
  } finally {
    globalThis.Element = previousElement;
    globalThis.document = previousDocument;
  }
});
