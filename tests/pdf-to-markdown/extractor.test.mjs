import assert from "node:assert/strict";
import test from "node:test";

import { getDocument as pdfjsGetDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { PDF_TO_MARKDOWN_LIMITS } from "../../src/lib/pdf-to-markdown/constants.mjs";
import { PdfToMarkdownError } from "../../src/lib/pdf-to-markdown/diagnostic.mjs";
import { extractPdfDocument } from "../../src/lib/pdf-to-markdown/extractor.mjs";
import { createPdfFixture } from "./pdf-fixture.mjs";

function hasCode(code) {
  return (error) => error instanceof PdfToMarkdownError
    && error.code === code
    && !("cause" in error);
}

function textItem(overrides = {}) {
  return {
    str: "Text",
    dir: "ltr",
    transform: [12, 0, 0, 12, 72, 720],
    width: 24,
    height: 12,
    fontName: "F1",
    hasEOL: false,
    ...overrides,
  };
}

function pageFixture(items, {
  width = 600,
  height = 800,
  transform = [1, 0, 0, -1, 0, 800],
  onTextContent,
} = {}) {
  return {
    getViewport({ scale }) {
      assert.equal(scale, 1);
      return { width, height, transform: [...transform] };
    },
    async getTextContent() {
      onTextContent?.();
      return {
        items,
        styles: Object.create(null),
        lang: null,
      };
    },
  };
}

function documentFixture(pages, {
  title = "Fixture title",
  metadataError,
  withDestroy = true,
} = {}) {
  const fixture = {
    numPages: pages.length,
    destroyCalls: 0,
    getPageCalls: [],
    async getMetadata() {
      if (metadataError) {
        throw metadataError;
      }
      return {
        info: { Title: title },
        metadata: null,
        contentDispositionFilename: null,
        contentLength: null,
      };
    },
    async getPage(pageNumber) {
      this.getPageCalls.push(pageNumber);
      return pages[pageNumber - 1];
    },
  };

  if (withDestroy) {
    fixture.destroy = async () => {
      fixture.destroyCalls += 1;
    };
  }
  return fixture;
}

function fakeGetDocument(document) {
  const task = {
    destroyCalls: 0,
    destroyed: false,
    promise: Promise.resolve(document),
    async destroy() {
      task.destroyCalls += 1;
      task.destroyed = true;
    },
  };
  const getDocument = (options) => {
    getDocument.calls.push(options);
    return task;
  };
  getDocument.calls = [];
  getDocument.task = task;
  return getDocument;
}

function rejectingGetDocument(error) {
  const task = {
    destroyCalls: 0,
    promise: Promise.reject(error),
    async destroy() {
      task.destroyCalls += 1;
    },
  };
  const getDocument = () => task;
  getDocument.task = task;
  return getDocument;
}

function pendingGetDocument() {
  let rejectLoading;
  const task = {
    destroyCalls: 0,
    promise: new Promise((_, reject) => {
      rejectLoading = reject;
    }),
    async destroy() {
      task.destroyCalls += 1;
      rejectLoading(new Error("internal loading task shutdown"));
    },
  };
  const getDocument = () => task;
  getDocument.task = task;
  return getDocument;
}

function twoPageFixture() {
  const sourceItem = textItem({
    str: "  Title  ",
    transform: [18, 0, 0, 18, 72, 720],
    width: 42,
    height: 18,
    fontName: "F2",
    hasEOL: true,
  });
  const fixture = documentFixture([
    pageFixture([
      sourceItem,
      textItem({ str: " Cafe\u0301\n  au\t lait ", transform: [12, 0, 0, 12, 72, 690] }),
    ]),
    pageFixture([
      textItem({
        str: "Rotated",
        dir: "rtl",
        transform: [10, 0, 0, 10, 20, 30],
        width: 35,
        height: 10,
        fontName: "F3",
      }),
    ], {
      width: 800,
      height: 600,
      transform: [0, 1, 1, 0, 0, 0],
    }),
  ], { title: "  Fixture title  " });
  fixture.sourceItem = sourceItem;
  return fixture;
}

function itemLimitFixture(count) {
  const repeatedItem = textItem({ str: "x", width: 6 });
  return documentFixture([pageFixture(new Array(count).fill(repeatedItem))]);
}

test("requires extraction inputs and rejects an already-aborted signal before loading", async () => {
  await assert.rejects(
    () => extractPdfDocument(new ArrayBuffer(1), { getDocument() {} }),
    TypeError,
  );
  await assert.rejects(
    () => extractPdfDocument(new Uint8Array([1]), { getDocument: null }),
    TypeError,
  );

  const controller = new AbortController();
  controller.abort();
  let loadingCalls = 0;
  await assert.rejects(
    () => extractPdfDocument(new Uint8Array([1]), {
      getDocument() {
        loadingCalls += 1;
      },
      signal: controller.signal,
    }),
    (error) => error?.name === "AbortError",
  );
  assert.equal(loadingCalls, 0);
});

test("normalizes positioned PDF.js text and reports page progress", async () => {
  const progress = [];
  const bytes = new Uint8Array([1, 2, 3]);
  const fixture = twoPageFixture();
  const getDocument = fakeGetDocument(fixture);
  const model = await extractPdfDocument(bytes, {
    getDocument,
    onProgress: (page, total) => progress.push([page, total]),
  });

  assert.equal(getDocument.calls.length, 1);
  assert.equal(getDocument.calls[0].disableAutoFetch, true);
  assert.deepEqual(getDocument.calls[0].data, bytes);
  assert.notEqual(getDocument.calls[0].data, bytes);
  assert.equal(model.metadata.title, "Fixture title");
  assert.equal(model.pageCount, 2);
  assert.deepEqual(model.pages[0], {
    number: 1,
    width: 600,
    height: 800,
    items: [
      {
        str: "Title",
        x: 72,
        y: 80,
        width: 42,
        height: 18,
        fontSize: 18,
        fontName: "F2",
        dir: "ltr",
        hasEOL: true,
      },
      {
        str: "Café au lait",
        x: 72,
        y: 110,
        width: 24,
        height: 12,
        fontSize: 12,
        fontName: "F1",
        dir: "ltr",
        hasEOL: false,
      },
    ],
  });
  assert.equal(model.pages[1].items[0].x, 30);
  assert.equal(model.pages[1].items[0].y, 20);
  assert.equal(model.pages[1].items[0].width, 10);
  assert.equal(model.pages[1].items[0].height, 35);
  assert.equal(model.pages[1].items[0].dir, "rtl");
  assert.deepEqual(progress, [[1, 2], [2, 2]]);

  assert.ok(Object.isFrozen(model));
  assert.ok(Object.isFrozen(model.metadata));
  assert.ok(Object.isFrozen(model.pages));
  assert.ok(Object.isFrozen(model.pages[0]));
  assert.ok(Object.isFrozen(model.pages[0].items));
  assert.ok(Object.isFrozen(model.pages[0].items[0]));
  assert.equal(Object.isFrozen(fixture.sourceItem), false);
  assert.equal(fixture.sourceItem.str, "  Title  ");
  assert.equal(fixture.destroyCalls, 1);
  assert.equal(getDocument.task.destroyCalls, 0);
});

test("supplies PDF.js with an independent ownership copy of extractor bytes", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const fixture = documentFixture([pageFixture([textItem()])]);
  const getDocument = fakeGetDocument(fixture);

  await extractPdfDocument(bytes, { getDocument });

  const supplied = getDocument.calls[0].data;
  assert.ok(supplied instanceof Uint8Array);
  assert.notEqual(supplied, bytes);
  assert.notEqual(supplied.buffer, bytes.buffer);
  assert.deepEqual(supplied, bytes);
});

test("ignores marked-content, empty, and zero-area artifacts before counting items", async () => {
  const ignoredSentinel = { type: "beginMarkedContent", id: "section" };
  const ignoredItems = new Array(PDF_TO_MARKDOWN_LIMITS.textItems + 1).fill(ignoredSentinel);
  const fixture = documentFixture([pageFixture([
    ...ignoredItems,
    { ...textItem({ str: "Marked content" }), type: "endMarkedContent" },
    textItem({ str: " \n\t " }),
    textItem({ str: "No width", width: 0 }),
    textItem({ str: "No height", height: 0 }),
    textItem({ str: "No transform", transform: [0, 0, 0, 0, 72, 720] }),
    textItem({ str: "Accepted", dir: "sideways", fontName: null }),
  ])]);
  const model = await extractPdfDocument(new Uint8Array([1]), {
    getDocument: fakeGetDocument(fixture),
  });

  assert.equal(model.pages[0].items.length, 1);
  assert.equal(model.pages[0].items[0].str, "Accepted");
  assert.equal(model.pages[0].items[0].dir, "ltr");
  assert.equal(model.pages[0].items[0].fontName, "");
});

test("reads metadata safely and caps a string title at 1,000 code points", async (t) => {
  await t.test("caps a trimmed title", async () => {
    const fixture = documentFixture([pageFixture([textItem()])], {
      title: `  ${"😀".repeat(1_001)}  `,
    });
    const model = await extractPdfDocument(new Uint8Array([1]), {
      getDocument: fakeGetDocument(fixture),
    });
    assert.equal(Array.from(model.metadata.title).length, 1_000);
    assert.equal(model.metadata.title, "😀".repeat(1_000));
  });

  await t.test("continues when metadata cannot be read", async () => {
    const fixture = documentFixture([pageFixture([textItem()])], {
      metadataError: new Error("private metadata parser detail"),
    });
    const model = await extractPdfDocument(new Uint8Array([1]), {
      getDocument: fakeGetDocument(fixture),
    });
    assert.equal(model.metadata.title, "");
  });

  await t.test("keeps a capped title trimmed", async () => {
    const fixture = documentFixture([pageFixture([textItem()])], {
      title: `${"a".repeat(999)} trailing`,
    });
    const model = await extractPdfDocument(new Uint8Array([1]), {
      getDocument: fakeGetDocument(fixture),
    });
    assert.equal(model.metadata.title, "a".repeat(999));
  });
});

test("enforces page and accepted-item ceilings before crossing them", async (t) => {
  await t.test("rejects page 501 before getPage", async () => {
    const fixture = documentFixture([]);
    fixture.numPages = PDF_TO_MARKDOWN_LIMITS.pages + 1;
    const getDocument = fakeGetDocument(fixture);
    await assert.rejects(
      () => extractPdfDocument(new Uint8Array([1]), { getDocument }),
      hasCode("pdf_page_limit"),
    );
    assert.deepEqual(fixture.getPageCalls, []);
    assert.equal(fixture.destroyCalls, 1);
    assert.equal(getDocument.task.destroyCalls, 0);
  });

  await t.test("rejects accepted item 50,001", async () => {
    const fixture = itemLimitFixture(PDF_TO_MARKDOWN_LIMITS.textItems + 1);
    await assert.rejects(
      () => extractPdfDocument(new Uint8Array([1]), {
        getDocument: fakeGetDocument(fixture),
      }),
      hasCode("pdf_item_limit"),
    );
    assert.equal(fixture.destroyCalls, 1);
  });
});

test("enforces the normalized source-text ceiling before retaining the crossing item", async (t) => {
  const halfLimit = "x".repeat(PDF_TO_MARKDOWN_LIMITS.sourceTextCodeUnits / 2);

  await t.test("accepts exactly 20,000,000 normalized code units", async () => {
    const fixture = documentFixture([pageFixture([
      textItem({ str: halfLimit }),
      textItem({ str: halfLimit }),
    ])]);
    const model = await extractPdfDocument(new Uint8Array([1]), {
      getDocument: fakeGetDocument(fixture),
    });
    assert.equal(
      model.pages[0].items.reduce((total, item) => total + item.str.length, 0),
      PDF_TO_MARKDOWN_LIMITS.sourceTextCodeUnits,
    );
  });

  await t.test("rejects code unit 20,000,001", async () => {
    const fixture = documentFixture([pageFixture([
      textItem({ str: halfLimit }),
      textItem({ str: halfLimit }),
      textItem({ str: "x" }),
    ])]);
    await assert.rejects(
      () => extractPdfDocument(new Uint8Array([1]), {
        getDocument: fakeGetDocument(fixture),
      }),
      hasCode("pdf_text_limit"),
    );
    assert.equal(fixture.destroyCalls, 1);
  });
});

test("maps PDF.js loading failures to safe diagnostics and destroys the loading task", async (t) => {
  await t.test("maps password exceptions", async () => {
    const sourceError = new Error("secret password parser detail");
    sourceError.name = "PasswordException";
    const getDocument = rejectingGetDocument(sourceError);
    await assert.rejects(
      () => extractPdfDocument(new Uint8Array([1]), { getDocument }),
      (error) => hasCode("password_pdf")(error)
        && !error.message.includes("secret")
        && !error.stack.includes("secret password parser detail"),
    );
    assert.equal(getDocument.task.destroyCalls, 1);
  });

  await t.test("maps other parser failures", async () => {
    const getDocument = rejectingGetDocument(new Error("private malformed object detail"));
    await assert.rejects(
      () => extractPdfDocument(new Uint8Array([1]), { getDocument }),
      (error) => hasCode("malformed_pdf")(error)
        && !error.message.includes("private")
        && !error.stack.includes("private malformed object detail"),
    );
    assert.equal(getDocument.task.destroyCalls, 1);
  });
});

test("abort destroys a resolved PDF.js resource exactly once and rejects with abort semantics", async () => {
  const controller = new AbortController();
  const fixture = documentFixture([
    pageFixture([textItem()], { onTextContent: () => controller.abort() }),
  ]);
  const getDocument = fakeGetDocument(fixture);

  await assert.rejects(
    () => extractPdfDocument(new Uint8Array([1]), {
      getDocument,
      signal: controller.signal,
    }),
    (error) => error?.name === "AbortError",
  );
  assert.equal(fixture.destroyCalls, 1);
  assert.equal(getDocument.task.destroyCalls, 0);
});

test("abort while loading destroys the loading task exactly once", async () => {
  const controller = new AbortController();
  const getDocument = pendingGetDocument();
  const extraction = extractPdfDocument(new Uint8Array([1]), {
    getDocument,
    signal: controller.signal,
  });
  controller.abort();

  await assert.rejects(extraction, (error) => error?.name === "AbortError");
  assert.equal(getDocument.task.destroyCalls, 1);
});

test("abort during asynchronous cleanup rejects with abort semantics", async () => {
  const controller = new AbortController();
  const fixture = documentFixture([pageFixture([textItem()])]);
  fixture.destroy = async () => {
    fixture.destroyCalls += 1;
    controller.abort();
    await Promise.resolve();
  };

  await assert.rejects(
    () => extractPdfDocument(new Uint8Array([1]), {
      getDocument: fakeGetDocument(fixture),
      signal: controller.signal,
    }),
    (error) => error?.name === "AbortError",
  );
  assert.equal(fixture.destroyCalls, 1);
});

test("parses a valid two-page in-memory PDF with the real PDF.js adapter", async () => {
  const bytes = createPdfFixture([
    [
      { text: "Fixture heading", x: 72, y: 720, size: 18, bold: true },
      { text: "Escaped (value) \\ path", x: 72, y: 690, size: 11, bold: false },
    ],
    [
      { text: "Second page text", x: 72, y: 720, size: 11, bold: false },
    ],
  ], { title: "Fixture document" });
  let loadingTask;
  const model = await extractPdfDocument(bytes, {
    getDocument(options) {
      loadingTask = pdfjsGetDocument({ ...options, verbosity: 0 });
      return loadingTask;
    },
  });
  const strings = model.pages.flatMap((page) => page.items.map((item) => item.str));

  assert.equal(model.metadata.title, "Fixture document");
  assert.equal(model.pageCount, 2);
  assert.ok(strings.includes("Fixture heading"));
  assert.ok(strings.includes("Escaped (value) \\ path"));
  assert.ok(strings.includes("Second page text"));
  assert.equal(loadingTask.destroyed, true);
});
