import assert from "node:assert/strict";
import test from "node:test";

import { PDF_TO_MARKDOWN_LIMITS } from "../../src/lib/pdf-to-markdown/constants.mjs";
import { PdfToMarkdownError } from "../../src/lib/pdf-to-markdown/diagnostic.mjs";
import { formatPdfAsMarkdown } from "../../src/lib/pdf-to-markdown/formatter.mjs";

const PAGE_WIDTH = 600;
const PAGE_HEIGHT = 800;

function line(str, {
  x = 50,
  y = 100,
  size = 11,
  width = Math.max(2, Array.from(str).length * size * 0.5),
  height = size,
  fontName = "Body",
  dir = "ltr",
  hasEOL = true,
} = {}) {
  return {
    str,
    x,
    y,
    width,
    height,
    fontSize: size,
    fontName,
    dir,
    hasEOL,
  };
}

function page(items, {
  number = 1,
  width = PAGE_WIDTH,
  height = PAGE_HEIGHT,
} = {}) {
  return { number, width, height, items };
}

function documentFixture(pagesOrItems, {
  title = "",
  pageCount,
} = {}) {
  const pages = pagesOrItems.length === 0 || "str" in (pagesOrItems[0] ?? {})
    ? [page(pagesOrItems)]
    : pagesOrItems.map((entry, index) => page(entry.items ?? entry, {
      number: entry.number ?? index + 1,
      width: entry.width ?? PAGE_WIDTH,
      height: entry.height ?? PAGE_HEIGHT,
    }));
  return {
    metadata: { title },
    pageCount: pageCount ?? pages.length,
    pages,
  };
}

function bodyFixture(text, options = {}) {
  return documentFixture([line(text, { y: 120, ...options })]);
}

function repeatedFurnitureFixture(count) {
  const body = ["Body page one.", "Body page two.", "Body page three."];
  return documentFixture(Array.from({ length: count }, (_, index) => page([
    line("Fixture Manual", { x: 45, y: 35, size: 9, width: 80 }),
    line(`Page ${index + 1} of ${count}`, { x: 500, y: 775, size: 9, width: 55 }),
    line(body[index] ?? `Body page ${index + 1}.`, { x: 50, y: 140, width: 210 }),
    ...(index === 1
      ? [line("Unique bottom footnote", { x: 50, y: 748, size: 8, width: 105 })]
      : []),
  ], { number: index + 1 })), { title: "" });
}

function twoColumnFixture({ streamOrder = "right-first", dir = "ltr" } = {}) {
  const title = line("Layout Test", {
    x: 45,
    y: 45,
    size: 20,
    width: 480,
    fontName: "Heading",
  });
  const left = [
    line("Left one", { x: 50, y: 120, width: 190, dir }),
    line("Left two", { x: 50, y: 142, width: 190, dir }),
  ];
  const right = [
    line("Right one", { x: 330, y: 120, width: 190, dir }),
    line("Right two", { x: 330, y: 142, width: 190, dir }),
  ];
  return documentFixture([
    title,
    ...(streamOrder === "right-first" ? [...right, ...left] : [...left, ...right]),
  ]);
}

function listAndTableFixture({ styledHeader = true } = {}) {
  const secondRowY = styledHeader ? 230 : 222;
  const thirdRowY = styledHeader ? 252 : 244;
  return documentFixture([
    line("- First item", { x: 50, y: 80, width: 150 }),
    line("continues onto its second visual line.", { x: 68, y: 96, width: 260 }),
    line("2) Ordered item", { x: 50, y: 126, width: 150 }),
    line("Field", {
      x: 50,
      y: 200,
      width: 70,
      size: styledHeader ? 12 : 11,
      fontName: styledHeader ? "Bold" : "Body",
    }),
    line("Value", {
      x: 260,
      y: 200,
      width: 80,
      size: styledHeader ? 12 : 11,
      fontName: styledHeader ? "Bold" : "Body",
    }),
    line("Privacy", { x: 50, y: secondRowY, width: 70 }),
    line("Local only", { x: 260, y: secondRowY, width: 100 }),
    line("Cost", { x: 50, y: thirdRowY, width: 70 }),
    line("No upload | no fee", { x: 260, y: thirdRowY, width: 150 }),
  ]);
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

function hasCode(code) {
  return (error) => error instanceof PdfToMarkdownError
    && error.code === code
    && !("cause" in error);
}

test("infers headings, joins wrapped prose, and balances hyphenation", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Method", { y: 40, size: 18 }),
    line("A deterministic conver-", { y: 80, size: 11, width: 470 }),
    line("ter joins wrapped prose.", { y: 94, size: 11 }),
  ]));
  assert.equal(result.markdown, "# Method\n\nA deterministic converter joins wrapped prose.\n");
});

test("removes repeated headers, footers, and page numbers only at margins", () => {
  const result = formatPdfAsMarkdown(repeatedFurnitureFixture(3));
  assert.doesNotMatch(result.markdown, /Fixture Manual|Page \d of 3/u);
  assert.match(result.markdown, /Body page one/u);
  assert.match(result.markdown, /Unique bottom footnote/u);
});

test("requires the exact repeated-margin threshold and retains matching body text", () => {
  const pages = Array.from({ length: 5 }, (_, index) => page([
    ...(index < 3 ? [line("Sixty percent", { y: 34, size: 9, width: 80 })] : []),
    ...(index < 2 ? [line("Only twice", { y: 54, size: 9, width: 70 })] : []),
    line(index === 4 ? "Sixty percent" : `Body ${index + 1}`, {
      y: 150,
      width: 120,
    }),
  ], { number: index + 1 }));
  const result = formatPdfAsMarkdown(documentFixture(pages));
  assert.equal(result.markdown.match(/Sixty percent/gu)?.length, 1);
  assert.match(result.markdown, /Only twice/u);
  assert.match(result.markdown, /^Sixty percent$/mu);
});

test("removes isolated numeric page numbers from multi-page margins", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    page([line("1", { x: 290, y: 780, size: 9, width: 6 }), line("Alpha", { y: 120 })]),
    page([line("27", { x: 288, y: 780, size: 9, width: 12 }), line("Beta", { y: 120 })], { number: 2 }),
  ]));
  assert.doesNotMatch(result.markdown, /^1$|^27$/mu);
  assert.match(result.markdown, /Alpha/u);
  assert.match(result.markdown, /Beta/u);
});

test("orders a full-width title, left column, then right column", () => {
  const result = formatPdfAsMarkdown(twoColumnFixture({ streamOrder: "right-first" }));
  assert.ok(result.markdown.indexOf("# Layout Test") < result.markdown.indexOf("Left one"));
  assert.ok(result.markdown.indexOf("Left two") < result.markdown.indexOf("Right one"));
  assert.doesNotMatch(result.markdown, /Left one Right one Left two/u);
});

test("reverses a vertical split when the region is majority right-to-left", () => {
  const result = formatPdfAsMarkdown(twoColumnFixture({ dir: "rtl" }));
  assert.ok(result.markdown.indexOf("Right one") < result.markdown.indexOf("Left one"));
  assert.ok(result.markdown.indexOf("Right two") < result.markdown.indexOf("Left one"));
});

test("uses source index only as the final tie-breaker without inventing geometry", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("First", { x: 50, y: 120, width: 25, hasEOL: false }),
    line("Second", { x: 50, y: 120, width: 35, hasEOL: false }),
  ]));
  assert.ok(result.markdown.indexOf("First") < result.markdown.indexOf("Second"));
});

test("emits nested-safe lists and a conservative table", () => {
  const result = formatPdfAsMarkdown(listAndTableFixture());
  assert.match(result.markdown, /- First item continues onto its second visual line\./u);
  assert.match(result.markdown, /1\. Ordered item/u);
  assert.match(result.markdown, /\| --- \| --- \|/u);
  assert.match(result.markdown, /\| Cost \| No upload \\\| no fee \|/u);
  assert.equal(result.summary.listItems, 2);
  assert.equal(result.summary.tables, 1);
});

test("uses blank Markdown headers when the first table row is not distinct", () => {
  const result = formatPdfAsMarkdown(listAndTableFixture({ styledHeader: false }));
  assert.match(result.markdown, /\|  \|  \|\n\| --- \| --- \|\n\| Field \| Value \|/u);
});

test("rejects sustained equal-width parallel prose as a table", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Left paragraph line one", { x: 40, y: 120, width: 220 }),
    line("Right paragraph line one", { x: 330, y: 120, width: 220 }),
    line("Left paragraph line two", { x: 40, y: 138, width: 220 }),
    line("Right paragraph line two", { x: 330, y: 138, width: 220 }),
    line("Left paragraph line three", { x: 40, y: 156, width: 220 }),
    line("Right paragraph line three", { x: 330, y: 156, width: 220 }),
  ]));
  assert.doesNotMatch(result.markdown, /\| --- \|/u);
  assert.equal(result.summary.tables, 0);
});

test("rejects short sustained equal-width parallel prose as a table", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Left prose 1", { x: 40, y: 120, width: 95 }),
    line("Right prose 1", { x: 330, y: 120, width: 100 }),
    line("Left prose 2", { x: 40, y: 138, width: 95 }),
    line("Right prose 2", { x: 330, y: 138, width: 100 }),
    line("Left prose 3", { x: 40, y: 156, width: 95 }),
    line("Right prose 3", { x: 330, y: 156, width: 100 }),
  ]));
  assert.doesNotMatch(result.markdown, /\| --- \|/u);
  assert.equal(result.summary.tables, 0);
});

test("escapes extracted Markdown and HTML metacharacters", () => {
  const result = formatPdfAsMarkdown(bodyFixture("# <script>*unsafe*</script> [link](x)"));
  assert.equal(
    result.markdown,
    "\\# &lt;script&gt;\\*unsafe\\*&lt;/script&gt; \\[link\\]\\(x\\)\n",
  );
});

test("escapes backslashes, backticks, underscores, and leading block markers", () => {
  const result = formatPdfAsMarkdown(bodyFixture("- \\path `code` _value_ > quote"));
  assert.equal(
    result.markdown,
    "- \\\\path \\`code\\` \\_value\\_ &gt; quote\n",
  );
});

test("escapes literal fence and plus block markers when they are not inferred syntax", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("~~~ literal fence", { y: 110, width: 120 }),
    line("+not a list", { y: 180, width: 80 }),
  ]));
  assert.equal(result.markdown, "\\~\\~\\~ literal fence\n\n\\+not a list\n");
});

test("escapes strikethrough and prevents inferred lists from becoming thematic breaks", () => {
  const strikethrough = formatPdfAsMarkdown(bodyFixture("~~unsafe~~"));
  assert.equal(strikethrough.markdown, "\\~\\~unsafe\\~\\~\n");

  const thematicBreak = formatPdfAsMarkdown(bodyFixture("- - -"));
  assert.equal(thematicBreak.markdown, "- \\- \\-\n");
  assert.notEqual(thematicBreak.markdown.trim(), "- - -");
});

test("prevents inferred list content from creating nested Markdown lists", () => {
  const unorderedChild = formatPdfAsMarkdown(bodyFixture("- - child"));
  assert.equal(unorderedChild.markdown, "- \\- child\n");

  const orderedChild = formatPdfAsMarkdown(bodyFixture("- 1. child"));
  assert.equal(orderedChild.markdown, "- 1\\. child\n");

  const orderedParent = formatPdfAsMarkdown(bodyFixture("1. - child"));
  assert.equal(orderedParent.markdown, "1. \\- child\n");
});

test("disarms GFM URL and email autolinks in prose, metadata titles, and tables", () => {
  const prose = formatPdfAsMarkdown(bodyFixture(
    "https://example.com www.example.com www._foo.bar.com _www.example.com user@example.com",
  ));
  assert.equal(
    prose.markdown,
    "https\\://example.com www\\.example.com www\\.\\_foo.bar.com \\_www\\.example.com user\\@example.com\n",
  );

  const structured = listAndTableFixture();
  structured.metadata.title = "https://title.example";
  structured.pages[0].items.find((item) => item.str === "Local only").str = "user@example.com";
  const result = formatPdfAsMarkdown(structured);
  assert.match(result.markdown, /^# https\\:\/\/title\.example$/mu);
  assert.match(result.markdown, /user\\@example\.com/u);
});

test("neutralizes GitHub math, entities, and invisible control payloads everywhere", () => {
  const prose = formatPdfAsMarkdown(bodyFixture(
    "$x$ &copy; A\u0000B\u001bC\u0080D\u202eE\u2066F\u200bG\u200cH\u200dI\u2060J\u206aK",
  ));
  assert.equal(
    prose.markdown,
    "&#36;x&#36; &amp;copy; A�B�C�D�E�F�G�H�I�J�K\n",
  );

  const structured = listAndTableFixture();
  structured.metadata.title = "$title$";
  structured.pages[0].items.find((item) => item.str === "- First item").str = "- $item$";
  structured.pages[0].items.find((item) => item.str === "Local only").str = "&copy;";
  const result = formatPdfAsMarkdown(structured);
  assert.match(result.markdown, /^# &#36;title&#36;$/mu);
  assert.match(result.markdown, /^- &#36;item&#36;/mu);
  assert.match(result.markdown, /\| Privacy \| &amp;copy; \|/u);
});

test("does not infer sentence-like large text as a heading", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Ordinary body establishes size.", { y: 100, size: 11, width: 220 }),
    line("This sentence ends.", { y: 150, size: 18, width: 180 }),
  ]));
  assert.doesNotMatch(result.markdown, /^#+ This sentence ends\.$/mu);
  assert.match(result.markdown, /This sentence ends\./u);
});

test("does not promote enlarged fragments that share a physical row", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Ordinary prose establishes the body size.", { y: 100, size: 11, width: 280 }),
    line("Left label", { x: 50, y: 160, size: 18, width: 120 }),
    line("Right value", { x: 330, y: 160, size: 18, width: 130 }),
  ]));
  assert.equal(result.summary.headings, 0);
  assert.doesNotMatch(result.markdown, /^#+ (?:Left label|Right value)$/mu);
});

test("infers a separated numbered section heading at body size", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Introduction prose establishes the body size.", { y: 90, size: 11, width: 280 }),
    line("2.1 Method", { y: 160, size: 11, width: 75 }),
    line("Procedure details follow here.", { y: 205, size: 11, width: 210 }),
  ]));
  assert.match(result.markdown, /^# 2\.1 Method$/mu);
});

test("deduplicates a metadata title that matches the first inferred heading", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Layout Test", { y: 70, size: 20, width: 180, fontName: "Heading" }),
    line("Body text.", { y: 130, size: 11, width: 100 }),
  ], { title: "  Layout   Test  " }));
  assert.equal(result.markdown.match(/^# Layout Test$/gmu)?.length, 1);
  assert.equal(result.summary.headings, 1);
});

test("prepends a distinct safe metadata title", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("Method", { y: 70, size: 18, width: 90 }),
    line("Body text.", { y: 130, size: 11, width: 100 }),
  ], { title: "Report <Draft>" }));
  assert.match(result.markdown, /^# Report &lt;Draft&gt;\n\n# Method/u);
  assert.equal(result.summary.headings, 2);
});

test("normalizes and escapes a multiline metadata title", () => {
  const malicious = {
    ...bodyFixture("Body text.", { y: 130 }),
    metadata: { title: "  # Report\n<script>*draft*</script>  " },
  };
  const result = formatPdfAsMarkdown(malicious);
  assert.match(
    result.markdown,
    /^# \\# Report &lt;script&gt;\\\*draft\\\*&lt;\/script&gt;\n\nBody text\./u,
  );
  assert.doesNotMatch(result.markdown, /\n<script>/u);
});

test("caps direct-call metadata titles at the extractor's 1,000-code-point contract", () => {
  const structured = bodyFixture("Body text.");
  structured.metadata.title = "😀".repeat(1_001);
  const result = formatPdfAsMarkdown(structured);
  assert.equal(Array.from(result.markdown.split("\n", 1)[0].slice(2)).length, 1_000);
});

test("starts a new within-page paragraph after a large gap or material indent", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("First visual line", { x: 50, y: 100, width: 220 }),
    line("continues here.", { x: 50, y: 116, width: 180 }),
    line("Separated by a large gap.", { x: 50, y: 180, width: 210 }),
    line("Materially indented paragraph.", { x: 120, y: 198, width: 240 }),
  ]));
  assert.equal(
    result.markdown,
    "First visual line continues here.\n\nSeparated by a large gap.\n\nMaterially indented paragraph.\n",
  );
});

test("merges compatible cross-page paragraphs", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    page([line("This paragraph continues", { x: 45, y: 690, width: 500 })]),
    page([line("across pages.", { x: 45, y: 105, width: 500 })], { number: 2 }),
  ]));
  assert.equal(result.markdown, "This paragraph continues across pages.\n");
});

test("does not merge terminal or geometry-incompatible cross-page paragraphs", () => {
  const terminal = formatPdfAsMarkdown(documentFixture([
    page([line("This paragraph ends.", { x: 45, y: 690, width: 500 })]),
    page([line("A new paragraph starts.", { x: 45, y: 105, width: 500 })], { number: 2 }),
  ]));
  assert.equal(terminal.markdown, "This paragraph ends.\n\nA new paragraph starts.\n");

  const shifted = formatPdfAsMarkdown(documentFixture([
    page([line("This paragraph continues", { x: 45, y: 690, width: 300 })]),
    page([line("in another column.", { x: 330, y: 105, width: 220 })], { number: 2 }),
  ]));
  assert.match(shifted.markdown, /continues\n\nin another/u);

  const narrowerColumn = formatPdfAsMarkdown(documentFixture([
    page([line("Wide paragraph continues", { x: 45, y: 690, width: 500 })]),
    page([
      line("narrow-column content.", { x: 45, y: 105, width: 220 }),
      line("Separate right column.", { x: 330, y: 105, width: 220 }),
    ], { number: 2 }),
  ]));
  assert.match(narrowerColumn.markdown, /continues\n\nnarrow-column/u);
  assert.doesNotMatch(narrowerColumn.markdown, /continues narrow-column/u);
});

test("removes soft hyphens while preserving compounds and en/em dashes", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("co\u00adoperate with a state-of-the-art tool – clear — stable.", {
      y: 120,
      width: 460,
    }),
  ]));
  assert.equal(
    result.markdown,
    "cooperate with a state-of-the-art tool – clear — stable.\n",
  );
});

test("uses the document lexicon to preserve a known hyphenated form", () => {
  const result = formatPdfAsMarkdown(documentFixture([
    line("A well-known pattern appears elsewhere.", { y: 100, width: 280 }),
    line("This is well-", { y: 150, width: 440 }),
    line("known behavior.", { y: 166, width: 180 }),
  ]));
  assert.match(result.markdown, /This is well-known behavior\./u);
});

test("returns frozen deterministic results without mutating the frozen model", () => {
  const model = deepFreeze(twoColumnFixture({ streamOrder: "right-first" }));
  const before = JSON.stringify(model);
  const first = formatPdfAsMarkdown(model);
  const second = formatPdfAsMarkdown(model);

  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(model), before);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.summary));
  assert.ok(Object.isFrozen(first.warnings));
  assert.ok(first.warnings.every((warning) => typeof warning === "string"));
  assert.deepEqual(Object.keys(first.summary), [
    "pages",
    "words",
    "headings",
    "listItems",
    "tables",
    "pagesWithoutText",
  ]);
});

test("counts empty pages and emits only content-safe warnings", () => {
  const secret = "Private manuscript phrase";
  const result = formatPdfAsMarkdown(documentFixture([
    page([line(secret, { y: 120 })]),
    page([], { number: 2 }),
    page([line("Last page.", { y: 120 })], { number: 3 }),
  ]));
  assert.equal(result.summary.pages, 3);
  assert.equal(result.summary.pagesWithoutText, 1);
  assert.match(result.warnings.join(" "), /1 page/u);
  assert.doesNotMatch(result.warnings.join(" "), new RegExp(secret, "u"));
});

test("rejects documents with no extractable text using a fixed diagnostic", () => {
  assert.throws(
    () => formatPdfAsMarkdown(documentFixture([page([]), page([], { number: 2 })])),
    hasCode("no_extractable_text"),
  );
});

test("accepts the exact Markdown ceiling and rejects one code unit over", () => {
  const acceptedText = "a".repeat(PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits - 1);
  const accepted = formatPdfAsMarkdown(bodyFixture(acceptedText, { width: 500 }));
  assert.equal(accepted.markdown.length, PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits);

  const rejectedText = `${acceptedText}a`;
  let scannedTail = false;
  const poisonTail = {
    get str() {
      scannedTail = true;
      throw new Error("the formatter scanned beyond a provably oversized run");
    },
  };
  assert.throws(
    () => formatPdfAsMarkdown(documentFixture([
      line(rejectedText, { y: 120, width: 500 }),
      poisonTail,
    ])),
    hasCode("markdown_limit"),
  );
  assert.equal(scannedTail, false);
});

test("rejects a provably oversized entity-heavy run before scanning later items", () => {
  let scannedTail = false;
  const poisonTail = {
    get str() {
      scannedTail = true;
      throw new Error("the formatter scanned beyond a provably oversized entity run");
    },
  };
  assert.throws(
    () => formatPdfAsMarkdown(documentFixture([
      line("$".repeat(2_000_000), { y: 120, width: 500 }),
      poisonTail,
    ])),
    hasCode("markdown_limit"),
  );
  assert.equal(scannedTail, false);
});

test("rejects more than 20,000,000 source text code units before layout", () => {
  const sharedChunk = "x".repeat(10_000_000);
  assert.throws(
    () => formatPdfAsMarkdown(documentFixture([
      line(sharedChunk, { y: 20, width: 500 }),
      line(sharedChunk, { y: 20, width: 500 }),
      line(sharedChunk, { y: 20, width: 500 }),
    ])),
    hasCode("pdf_text_limit"),
  );
});

test("applies the source text ceiling after NFC expansion", () => {
  const expandingScalar = "\u{1D160}";
  assert.equal(expandingScalar.length, 2);
  assert.equal(expandingScalar.normalize("NFC").length, 6);

  const sourceText = expandingScalar.repeat(3_333_334);
  assert.ok(sourceText.length < PDF_TO_MARKDOWN_LIMITS.sourceTextCodeUnits);
  assert.ok(sourceText.normalize("NFC").length > PDF_TO_MARKDOWN_LIMITS.sourceTextCodeUnits);
  assert.throws(
    () => formatPdfAsMarkdown(bodyFixture(sourceText, { width: 500 })),
    hasCode("pdf_text_limit"),
  );
});

test("accepts 500 pages and rejects page 501 before inspecting page content", () => {
  const pages = Array.from({ length: PDF_TO_MARKDOWN_LIMITS.pages }, (_, index) => page(
    index === 0 ? [line("Body text.")] : [],
    { number: index + 1 },
  ));
  const accepted = formatPdfAsMarkdown(documentFixture(pages));
  assert.equal(accepted.summary.pages, PDF_TO_MARKDOWN_LIMITS.pages);

  let inspectedOverflowPage = false;
  const overflowPage = {
    number: PDF_TO_MARKDOWN_LIMITS.pages + 1,
    get width() {
      inspectedOverflowPage = true;
      throw new Error("page 501 was inspected");
    },
    height: PAGE_HEIGHT,
    items: [],
  };
  assert.throws(
    () => formatPdfAsMarkdown({
      metadata: { title: "" },
      pageCount: PDF_TO_MARKDOWN_LIMITS.pages + 1,
      pages: [...pages, overflowPage],
    }),
    hasCode("pdf_page_limit"),
  );
  assert.equal(inspectedOverflowPage, false);
});

test("accepts 50,000 positioned items and rejects item 50,001", () => {
  const count = 50_000;
  assert.equal(count, PDF_TO_MARKDOWN_LIMITS.textItems);
  const items = Array.from({ length: count }, (_, index) => line("word", {
    x: 50,
    y: 100 + index * 20,
    width: 24,
  }));
  const result = formatPdfAsMarkdown(documentFixture([
    page(items, { width: 600, height: count * 20 + 200 }),
  ]));
  assert.equal(result.summary.words, count);
  assert.equal(result.markdown.length, count * 5);

  assert.throws(
    () => formatPdfAsMarkdown(documentFixture([
      page([...items, line("overflow", {
        x: 50,
        y: 100 + count * 20,
        width: 48,
      })], { width: 600, height: (count + 1) * 20 + 200 }),
    ])),
    hasCode("pdf_item_limit"),
  );
});
