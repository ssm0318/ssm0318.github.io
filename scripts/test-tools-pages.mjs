import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_OVERLEAF_RELAY_URL,
  buildTools,
  normalizeOverleafRelayUrl,
} from "../src/lib/latex-tools/registry.mjs";

const OVERLEAF_RELAY_URL = "https://pxxe6xdwu4dfrrug52sujlcea40ahxzh.lambda-url.us-east-1.on.aws/relay";

assert.equal(DEFAULT_OVERLEAF_RELAY_URL, OVERLEAF_RELAY_URL);
assert.equal(normalizeOverleafRelayUrl(OVERLEAF_RELAY_URL), OVERLEAF_RELAY_URL);
for (const value of [
  "https://overleaf-source-relay.jaewonk.workers.dev",
  `${OVERLEAF_RELAY_URL}/`,
  "https://different.lambda-url.us-east-1.on.aws/relay",
  "https://pxxe6xdwu4dfrrug52sujlcea40ahxzh.lambda-url.us-east-1.on.aws/admin",
  "https://attacker.test/relay",
  "",
]) assert.equal(normalizeOverleafRelayUrl(value), "");

assert.deepEqual(
  buildTools().map(({ id }) => id),
  ["latex-flattener", "change-marker", "pdf-to-markdown", "zoom-transcript-converter"],
  "tools navigation should contain only the four public document tools",
);


// The lazy DOCX dependency ships compatibility-only diagnostics that are outside
// this application's control. This narrow policy permits only its read-only
// localStorage compatibility probe and dormant console methods; all application
// bundles remain subject to the stricter no-capability rule below.
const ZOOM_DOCX_VENDOR_POLICY = Object.freeze({
  compatibilityMarkers: Object.freeze([
    "try{if(!D.localStorage)",
    "var t=D.localStorage[e]",
    "console.warn",
    "console.error",
    "console.trace",
    "console.log",
    "throwDeprecation",
    "traceDeprecation",
  ]),
  consoleMethods: Object.freeze(["warn", "error", "trace", "log"]),
});

function assertZoomDocxVendorPolicy(source) {
  for (const marker of ZOOM_DOCX_VENDOR_POLICY.compatibilityMarkers) {
    assert.ok(source.includes(marker), `expected lazy DOCX vendor compatibility marker: ${marker}`);
  }
  const capabilities = [...new Set(source.match(/localStorage|sessionStorage|indexedDB|serviceWorker|fetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts\s*\(/gu) ?? [])];
  assert.deepEqual(capabilities, ["localStorage"], "expected only the allowlisted localStorage compatibility probe in the lazy DOCX vendor");
  assert.equal((source.match(/\blocalStorage\b/gu) ?? []).length, 2, "expected exactly the two read-only localStorage compatibility-probe references");
  assert.doesNotMatch(source, /localStorage\.(?:setItem|removeItem|clear)|localStorage(?:\[[^\]]+\]|\.\w+)\s*=/u, "expected no localStorage write in the lazy DOCX vendor");
  assert.doesNotMatch(source, /\bimportScripts\s*\(/u, "expected no importScripts network call in the lazy DOCX vendor");
  const methods = [...new Set([...source.matchAll(/console\.(\w+)/gu)].map((match) => match[1]))];
  assert.deepEqual(methods.sort(), [...ZOOM_DOCX_VENDOR_POLICY.consoleMethods].sort(), "expected only allowlisted dormant console methods in the lazy DOCX vendor");
  assert.doesNotMatch(source, /(?:transcript|zoom).{0,120}console|console.{0,120}(?:transcript|zoom)/iu, "expected no transcript-adjacent console use in the lazy DOCX vendor");
}

function isHtmlWhitespace(value) {
  return value === " " || value === "\t" || value === "\n"
    || value === "\f" || value === "\r";
}

function findMarkupEnd(source, start) {
  let quote = null;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = null;
    } else if (character === "\"" || character === "'") {
      quote = character;
    } else if (character === ">") {
      return index + 1;
    }
  }
  return source.length;
}

function parseHtmlStartTags(html) {
  const source = String(html);
  const tags = [];
  let cursor = 0;

  while (cursor < source.length) {
    const start = source.indexOf("<", cursor);
    if (start === -1) break;
    if (source.startsWith("<!--", start)) {
      const end = source.indexOf("-->", start + 4);
      cursor = end === -1 ? source.length : end + 3;
      continue;
    }

    const marker = source[start + 1];
    if (marker === "/" || marker === "!" || marker === "?") {
      cursor = findMarkupEnd(source, start + 2);
      continue;
    }
    if (!/[A-Za-z]/u.test(marker ?? "")) {
      cursor = start + 1;
      continue;
    }

    cursor = start + 1;
    const nameStart = cursor;
    while (/[A-Za-z0-9:-]/u.test(source[cursor] ?? "")) cursor += 1;
    const name = source.slice(nameStart, cursor).toLowerCase();
    const attributes = [];
    let complete = false;
    let selfClosing = false;

    while (cursor < source.length) {
      while (isHtmlWhitespace(source[cursor])) cursor += 1;
      if (source[cursor] === ">") {
        cursor += 1;
        complete = true;
        break;
      }
      if (source[cursor] === "/" && source[cursor + 1] === ">") {
        cursor += 2;
        complete = true;
        selfClosing = true;
        break;
      }

      const attributeStart = cursor;
      while (cursor < source.length
        && !isHtmlWhitespace(source[cursor])
        && !"\"'<>/=".includes(source[cursor])) {
        cursor += 1;
      }
      if (cursor === attributeStart) {
        cursor += 1;
        continue;
      }
      const attributeName = source.slice(attributeStart, cursor).toLowerCase();
      while (isHtmlWhitespace(source[cursor])) cursor += 1;
      let value = null;
      let hasValue = false;
      if (source[cursor] === "=") {
        hasValue = true;
        cursor += 1;
        while (isHtmlWhitespace(source[cursor])) cursor += 1;
        const quote = source[cursor] === "\"" || source[cursor] === "'"
          ? source[cursor]
          : null;
        if (quote) {
          cursor += 1;
          const valueStart = cursor;
          while (cursor < source.length && source[cursor] !== quote) cursor += 1;
          value = source.slice(valueStart, cursor);
          if (source[cursor] === quote) cursor += 1;
        } else {
          const valueStart = cursor;
          while (cursor < source.length
            && !isHtmlWhitespace(source[cursor])
            && source[cursor] !== ">"
            && !(source[cursor] === "/" && source[cursor + 1] === ">")) {
            cursor += 1;
          }
          value = source.slice(valueStart, cursor);
        }
      }
      attributes.push(Object.freeze({ name: attributeName, value, hasValue }));
    }

    if (!complete) break;
    tags.push(Object.freeze({ name, attributes: Object.freeze(attributes) }));
    if (!selfClosing && (name === "script" || name === "style")) {
      const closingTag = new RegExp(`</${name}\\s*>`, "igu");
      closingTag.lastIndex = cursor;
      const match = closingTag.exec(source);
      cursor = match ? match.index + match[0].length : source.length;
    }
  }
  return tags;
}

function assertExactAttributeHook(html, { attribute, tag, hidden }) {
  const matches = [];
  for (const startTag of parseHtmlStartTags(html)) {
    for (const parsedAttribute of startTag.attributes) {
      if (parsedAttribute.name === attribute) matches.push(startTag);
    }
  }
  assert.equal(
    matches.length,
    1,
    `expected exactly one ${attribute} hook`,
  );
  assert.equal(
    matches[0].name,
    tag,
    `expected ${attribute} on <${tag}>`,
  );
  const hiddenCount = matches[0].attributes
    .filter((parsedAttribute) => parsedAttribute.name === "hidden")
    .length;
  if (hidden === true) {
    assert.equal(hiddenCount, 1, `expected ${attribute} to be hidden`);
  } else if (hidden === false) {
    assert.equal(hiddenCount, 0, `expected ${attribute} to be visible`);
  }
}

function assertPdfFileInputContract(html) {
  const matches = [];
  for (const startTag of parseHtmlStartTags(html)) {
    for (const parsedAttribute of startTag.attributes) {
      if (parsedAttribute.name === "data-file-input") matches.push(startTag);
    }
  }
  assert.equal(matches.length, 1, "expected exactly one data-file-input hook");
  const input = matches[0];
  assert.equal(input.name, "input", "expected data-file-input on <input>");

  const exactAttribute = (name) => {
    const occurrences = input.attributes.filter((attribute) => attribute.name === name);
    assert.equal(occurrences.length, 1, `expected exactly one ${name} attribute on data-file-input`);
    return occurrences[0];
  };
  const type = exactAttribute("type");
  assert.equal(type.value?.toLowerCase(), "file", "expected data-file-input type to be file");
  const accept = exactAttribute("accept");
  assert.equal(
    accept.value?.toLowerCase(),
    ".pdf,application/pdf",
    "expected data-file-input accept to be the exact PDF list",
  );
  exactAttribute("multiple");
}

const PDF_BULK_HOOKS = Object.freeze([
  Object.freeze({ attribute: "data-file-ledger", tag: "ul", hidden: true }),
  Object.freeze({ attribute: "data-result-summary", tag: "p" }),
  Object.freeze({ attribute: "data-result-failures", tag: "section", hidden: true }),
  Object.freeze({ attribute: "data-result-failure-list", tag: "ul" }),
  Object.freeze({ attribute: "data-result-select-wrap", tag: "div", hidden: true }),
  Object.freeze({ attribute: "data-result-select", tag: "select" }),
  Object.freeze({ attribute: "data-download", tag: "button", hidden: false }),
  Object.freeze({ attribute: "data-download-anchor", tag: "a", hidden: true }),
]);

for (const spec of PDF_BULK_HOOKS) {
  const hidden = spec.hidden === true ? " hidden" : "";
  const valid = `<${spec.tag} class="contract" ${spec.attribute}${hidden} aria-label="Contract"></${spec.tag}>`;
  assert.doesNotThrow(() => assertExactAttributeHook(valid, spec));
  assert.throws(
    () => assertExactAttributeHook(valid.replace(spec.attribute, "data-missing-hook"), spec),
    undefined,
    `expected a missing ${spec.attribute} hook to fail`,
  );
  assert.throws(
    () => assertExactAttributeHook(`${valid}${valid}`, spec),
    undefined,
    `expected a duplicate ${spec.attribute} hook to fail`,
  );
  const wrongTag = valid
    .replace(`<${spec.tag}`, "<span")
    .replace(`</${spec.tag}>`, "</span>");
  assert.throws(
    () => assertExactAttributeHook(wrongTag, spec),
    undefined,
    `expected ${spec.attribute} on the wrong tag to fail`,
  );
  if (typeof spec.hidden === "boolean") {
    const wrongVisibility = spec.hidden
      ? valid.replace(" hidden", "")
      : valid.replace(` ${spec.attribute}`, ` ${spec.attribute} hidden`);
    assert.throws(
      () => assertExactAttributeHook(wrongVisibility, spec),
      undefined,
      `expected ${spec.attribute} with wrong hidden semantics to fail`,
    );
    if (spec.hidden) {
      assert.throws(
        () => assertExactAttributeHook(valid.replace(" hidden", " hidden hidden"), spec),
        undefined,
        `expected ${spec.attribute} with duplicate hidden attributes to fail`,
      );
    }
  }
}
assert.throws(
  () => assertExactAttributeHook(
    "<div data-result-select-wrap></div>",
    PDF_BULK_HOOKS.find(({ attribute }) => attribute === "data-result-select"),
  ),
  undefined,
  "expected data-result-select-wrap not to satisfy data-result-select",
);
assert.doesNotThrow(() => assertExactAttributeHook(
  "<a hidden aria-label=Download data-download-anchor></a>",
  PDF_BULK_HOOKS.find(({ attribute }) => attribute === "data-download-anchor"),
));
const resultSelectSpec = PDF_BULK_HOOKS.find(
  ({ attribute }) => attribute === "data-result-select",
);
for (const [html, description] of [
  ["<select class=\"x data-result-select y\">", "an attribute value"],
  ["<select class=data-result-select>", "an unquoted attribute value"],
  ["<!-- <select data-result-select></select> -->", "an HTML comment"],
  ["<!doctype data-result-select>", "a declaration"],
  ["</select data-result-select>", "a closing tag"],
  ["<select data-result-select data-result-select>", "a duplicate attribute"],
  ["<script>const hook = '<select data-result-select></select>';</script>", "script text"],
  ["<style>.x::before { content: '<select data-result-select>'; }</style>", "style text"],
]) {
  assert.throws(
    () => assertExactAttributeHook(html, resultSelectSpec),
    undefined,
    `expected data-result-select in ${description} not to satisfy the hook contract`,
  );
}
assert.doesNotThrow(() => assertExactAttributeHook(
  "<select title=\"A > B with whitespace\" data-result-select>",
  resultSelectSpec,
));

const validPdfFileInput = "<input data-file-input type=\"file\" accept=\".pdf,application/pdf\" multiple>";
assert.doesNotThrow(() => assertPdfFileInputContract(validPdfFileInput));
assert.doesNotThrow(() => assertPdfFileInputContract(
  "<INPUT MULTIPLE ACCEPT='.PDF,APPLICATION/PDF' TYPE=FILE DATA-FILE-INPUT>",
));
for (const [html, description] of [
  [validPdfFileInput.replace(" data-file-input", ""), "a missing file-input hook"],
  [validPdfFileInput.replace(" data-file-input", " data-file-input data-file-input"), "a duplicate file-input hook"],
  [validPdfFileInput.replace("<input", "<div"), "the file-input hook on the wrong tag"],
  [validPdfFileInput.replace(" type=\"file\"", ""), "a missing type attribute"],
  [validPdfFileInput.replace(" type=\"file\"", " type=\"file\" type=\"file\""), "a duplicate type attribute"],
  [validPdfFileInput.replace("type=\"file\"", "type=\"text\""), "the wrong type value"],
  [validPdfFileInput.replace(" accept=\".pdf,application/pdf\"", ""), "a missing accept attribute"],
  [validPdfFileInput.replace(" accept=\".pdf,application/pdf\"", " accept=\".pdf,application/pdf\" accept=\".pdf,application/pdf\""), "a duplicate accept attribute"],
  [validPdfFileInput.replace(".pdf,application/pdf", "application/pdf"), "the wrong accept value"],
  [validPdfFileInput.replace(" multiple", ""), "a missing multiple attribute"],
  [validPdfFileInput.replace(" multiple", " multiple multiple"), "a duplicate multiple attribute"],
  [validPdfFileInput.replace(" multiple", " title=\"multiple\""), "multiple only inside another attribute value"],
  ["<div title=\"<input data-file-input type=file accept='.pdf,application/pdf' multiple>\"></div>", "file-input tokens inside an attribute value"],
  ["<!-- <input data-file-input type=file accept='.pdf,application/pdf' multiple> -->", "a file input inside a comment"],
  ["<script>const input = '<input data-file-input type=file accept=\".pdf,application/pdf\" multiple>';</script>", "a file input inside script text"],
  ["<style>.x { content: '<input data-file-input type=file accept=\".pdf,application/pdf\" multiple>'; }</style>", "a file input inside style text"],
]) {
  assert.throws(
    () => assertPdfFileInputContract(html),
    undefined,
    `expected ${description} not to satisfy the PDF file-input contract`,
  );
}

const toolsPath = path.resolve("dist/tools/index.html");
const markerPath = path.resolve("dist/tools/change-marker/index.html");
const pdfPath = path.resolve("dist/tools/pdf-to-markdown/index.html");
const zoomPath = path.resolve("dist/tools/zoom-transcript-converter/index.html");
const legacyPath = path.resolve("dist/latex-flattener/index.html");

assert.ok(existsSync(toolsPath), "expected /tools/ to build as a static page");
assert.ok(
  existsSync(markerPath),
  "expected /tools/change-marker/ to build as a static page",
);
assert.ok(
  existsSync(pdfPath),
  "expected /tools/pdf-to-markdown/ to build as a static page",
);
assert.ok(
  existsSync(zoomPath),
  "expected /tools/zoom-transcript-converter/ to build as a static page",
);
assert.ok(
  existsSync(legacyPath),
  "expected /latex-flattener/ to remain as a compatibility page",
);

const toolsHtml = await readFile(toolsPath, "utf8");
const markerHtml = await readFile(markerPath, "utf8");

assert.match(
  markerHtml,
  /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/u,
  "tools pages should use the shared static site favicon",
);
const pdfHtml = await readFile(pdfPath, "utf8");
const zoomHtml = await readFile(zoomPath, "utf8");
const legacyHtml = await readFile(legacyPath, "utf8");
const deployWorkflow = await readFile(".github/workflows/deploy.yml", "utf8");

assert.match(
  deployWorkflow,
  /PUBLIC_OVERLEAF_RELAY_URL:.*pxxe6xdwu4dfrrug52sujlcea40ahxzh\.lambda-url\.us-east-1\.on\.aws\/relay/u,
  "expected the Pages build to default to the exact deployed Lambda relay",
);

const toolPages = [
  [toolsHtml, "/tools/"],
  [markerHtml, "/tools/change-marker/"],
  [pdfHtml, "/tools/pdf-to-markdown/"],
  [zoomHtml, "/tools/zoom-transcript-converter/"],
];
const tabHrefs = [
  "/tools/",
  "/tools/change-marker/",
  "/tools/pdf-to-markdown/",
  "/tools/zoom-transcript-converter/",
];

for (const [html, currentHref] of toolPages) {
  assert.match(html, /role="navigation"[^>]*aria-label="Tools"/u);
  assert.doesNotMatch(html, /Browser-based utilities for preparing manuscripts and documents\./u);
  const tabs = /<nav class="tools-tabs"[^>]*>([\s\S]*?)<\/nav>/u.exec(html)?.[1] ?? "";
  for (const href of tabHrefs) {
    const escapedHref = href.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const link = new RegExp(`<a[^>]*href="${escapedHref}"[^>]*>`, "u").exec(tabs)?.[0];
    assert.ok(link, `expected ${currentHref} to link to ${href}`);
    if (href === currentHref) {
      assert.match(link, /aria-current="page"/u);
    } else {
      assert.doesNotMatch(link, /aria-current/u);
    }
  }
  assert.doesNotMatch(tabs, /Citation Library|Bibliography Cleaner|Citation Validator/u, "tools tabs should not expose citation tools");
  assert.match(html, /googletagmanager|gtag\s*\(/iu, `${currentHref} should include site analytics`);
}

assert.doesNotMatch(
  toolsHtml,
  /\.tools-tabs\{[^}]*overflow-x:auto/u,
  "tools navigation should wrap rather than render a scrollbar",
);

for (const [html, currentHref] of toolPages) {
  assert.doesNotMatch(html, /<details class="tool-example">/u, `${currentHref} should not show example disclosures`);
}

assert.match(
  toolsHtml,
  /<strong>Private processing\.<\/strong><span>This static site does not store your files, pasted text, or generated outputs\. A public Overleaf link is retrieved only to prepare your download\.<\/span>/u,
  "the flattener should place the privacy explanation in its existing privacy panel",
);

assert.doesNotMatch(markerHtml, /without analytics/u, "change marker should not promise analytics are disabled");

for (const [html, sourceCount] of [[toolsHtml, 1], [markerHtml, 2]]) {
  assert.equal(
    (html.match(/<button[^>]+data-open-overleaf[^>]*>/gu) ?? []).length,
    sourceCount,
    "each Overleaf input should offer the guided ZIP fallback",
  );
  assert.match(html, /Download as source \(\.zip\)/u);
}

for (const html of toolPages.map(([page]) => page)) {
  assert.doesNotMatch(html, /Private browser tool|tools-privacy-label/u);
}

assert.match(toolsHtml, /href="\/tools\/"[^>]*aria-current="page"/u);
assert.match(toolsHtml, /href="\/tools\/change-marker\/"/u);
assert.match(toolsHtml, /href="\/tools\/pdf-to-markdown\/"/u);
assert.match(toolsHtml, /href="\/publications\/"[^>]*>Publications<\/a>/u);
assert.match(toolsHtml, /href="\/tools\/"[^>]*aria-current="page"[^>]*>Tools<\/a>/u);
assert.match(toolsHtml, /data-latex-flattener(?:[=\s>])/u);
assert.match(toolsHtml, /type="radio" name="media-mode" value="include" checked/u);
assert.match(toolsHtml, /type="radio" name="media-mode" value="omit"/u);
assert.match(toolsHtml, /id="project-zip"[\s\S]*name="media-mode"/u, "offer ZIP upload before output settings");
assert.match(toolsHtml, /<section[^>]*data-output-naming[\s\S]*type="checkbox" id="rename-main"[\s\S]*<\/section>/u);
assert.match(toolsHtml, /Replace the main <code>\.tex<\/code> filename with this title/u);
for (const [html, zipIds] of [[toolsHtml, ["project-zip"]], [markerHtml, ["original-project-zip", "revised-project-zip"]]]) {
  const tags = parseHtmlStartTags(html);
  assert.equal(tags.filter(({ attributes }) => attributes.some(({ name }) => name === "data-project-source")).length, zipIds.length);
  for (const id of zipIds) {
    const input = tags.find(({ name, attributes }) => name === "input" && attributes.some((a) => a.name === "id" && a.value === id));
    assert.ok(input?.attributes.some((a) => a.name === "class" && a.value.split(" ").includes("latex-zip-input")), "keep the native input accessible without a separate visible button");
    assert.equal(tags.filter(({ name, attributes }) => name === "label" && attributes.some((a) => a.name === "for" && a.value === id)).length, 1);
  }
}
assert.doesNotMatch(toolsHtml, /Preserve editable files/u);
assert.doesNotMatch(toolsHtml, /TeX and BibTeX files only/u);
const configuredRelayUrl = normalizeOverleafRelayUrl(
  process.env.PUBLIC_OVERLEAF_RELAY_URL ?? DEFAULT_OVERLEAF_RELAY_URL,
);
assert.ok(configuredRelayUrl, "expected the build relay URL to be allowlisted");
for (const html of [toolsHtml, markerHtml]) {
  assert.ok(
    html.includes(`data-relay-url="${configuredRelayUrl}"`),
    "expected the LaTeX tool to use the normalized configured relay URL",
  );
}
assert.doesNotMatch(toolsHtml, /One paper\. Three clean pieces/u);
assert.doesNotMatch(toolsHtml, /dependency-stitch/u);
assert.doesNotMatch(toolsHtml, /source-number|01 \/ SOURCE|02 \/ PROCESS|03 \/ OUTPUT/u);

assert.match(markerHtml, /href="\/tools\/"/u);
assert.match(
  markerHtml,
  /href="\/tools\/change-marker\/"[^>]*aria-current="page"/u,
);
assert.match(markerHtml, /data-latex-change-marker(?:[=\s>])/u);
assert.match(markerHtml, /data-source-side="original"/u);
assert.match(markerHtml, /data-source-side="revised"/u);
assert.match(markerHtml, /Original project/u);
assert.match(markerHtml, /Revised project/u);
assert.match(markerHtml, /name="color-mode" value="two" checked/u);
assert.match(markerHtml, /name="color-mode" value="one"/u);
assert.match(markerHtml, /name="keep-revised-structure"[^>]*aria-describedby="marker-layout-note"/u);
assert.match(markerHtml, /data-summary-layout/u);
assert.match(markerHtml, /data-summary-original-root/u);
assert.match(markerHtml, /data-summary-revised-root/u);
assert.match(markerHtml, /data-summary-color-mode/u);
assert.match(markerHtml, /data-status tabindex="-1"/u);
assert.doesNotMatch(markerHtml, /<form(?:[\s>])/iu);
assert.doesNotMatch(markerHtml, /latexdiff|strike|line-through/iu);

assert.match(pdfHtml, /data-pdf-to-markdown(?:[=\s>])/u);
assertPdfFileInputContract(pdfHtml);
for (const spec of PDF_BULK_HOOKS) assertExactAttributeHook(pdfHtml, spec);
assert.match(pdfHtml, /aria-label="Selected PDF files"/u);
assert.match(pdfHtml, /Up to 20 PDFs · 50 MiB and 500 pages each · 250 MiB total/u);
assert.match(pdfHtml, /Your PDFs and Markdown stay in this tab and are not stored\./u);
assert.match(pdfHtml, /data-progress-panel/u);
assert.match(pdfHtml, /data-status[^>]*role="status"|role="status"[^>]*data-status/u);
assert.match(pdfHtml, /data-progress(?:[=\s>])/u);
assert.match(pdfHtml, /data-error(?:[=\s>])/u);
assert.match(pdfHtml, /data-error-message/u);
assert.match(pdfHtml, /data-result(?:[=\s>])/u);
assert.match(pdfHtml, /<label[^>]*for="markdown-output"[^>]*>Markdown output<\/label>/u);
assert.match(pdfHtml, /<textarea[^>]*id="markdown-output"[^>]*data-markdown-output/u);
assert.match(pdfHtml, />Copy selected Markdown<\/button>/u);
assert.match(pdfHtml, />Convert another batch<\/button>/u);
assert.match(pdfHtml, />Cancel and reset<\/button>/u);
assert.match(pdfHtml, />Reset and try again<\/button>/u);
assert.doesNotMatch(pdfHtml, /<form(?:[\s>])/iu);
assert.doesNotMatch(
  pdfHtml,
  /localStorage|sessionStorage|indexedDB|serviceWorker|document\.cookie/iu,
);

assert.match(zoomHtml, /data-zoom-transcript-converter(?:[=\s>])/u);
const transcriptDropArea = zoomHtml.match(/<label\b[^>]*data-drop-target[^>]*>([\s\S]*?)<\/label>/u)?.[1] ?? "";
assert.match(transcriptDropArea, /Tip: Use participant IDs in filenames[\s\S]*P01\.vtt[\s\S]*P01_cleaned\.docx/u);
assert.match(zoomHtml, /href="\/tools\/zoom-transcript-converter\/"[^>]*aria-current="page"/u);
assert.match(zoomHtml, /accept="\.vtt,\.txt,text\/vtt,text\/plain"/u);
assert.match(zoomHtml, /multiple/u);
assert.match(zoomHtml, /data-file-ledger/u);
assert.match(zoomHtml, /name="output-format" value="docx" checked/u);
assert.match(zoomHtml, /name="output-format" value="txt"/u);
assert.match(zoomHtml, /name="output-format" value="both"/u);
assert.match(zoomHtml, /data-anonymize[^>]*checked/u);
assert.match(zoomHtml, /data-preserved-names/u);
assert.match(zoomHtml, /data-merge-speakers[^>]*checked/u);
assert.match(zoomHtml, /data-include-timestamps[^>]*checked/u);
assert.match(zoomHtml, />Convert transcripts<\/button>/u);
assert.match(zoomHtml, /Your transcripts and cleaned files stay in this tab and are not stored\./u);
assert.match(zoomHtml, /<h3[^>]*data-preview-heading[^>]*>Preview<\/h3>/u);
assert.match(zoomHtml, /<select[^>]*data-preview-select[^>]*aria-label="Preview transcript"/u);
assert.doesNotMatch(zoomHtml, /<form(?:[\s>])/iu);
assert.doesNotMatch(zoomHtml, /localStorage|sessionStorage|indexedDB|serviceWorker|document\.cookie|fetch\s*\(|XMLHttpRequest|sendBeacon|console\.(?:log|info|warn|error)/iu);

const assetDirectory = path.resolve("dist/_astro");
const assetNames = await readdir(assetDirectory);
const workerAssets = assetNames.filter((name) =>
  /^processor\.worker-[A-Za-z\d_-]+\.js$/u.test(name),
);
assert.equal(workerAssets.length, 2, "expected both LaTeX worker bundles");
const markerClientAsset = /src="\/_astro\/([^"/]*LatexChangeMarkerTool[^"/]*\.js)"/u.exec(
  markerHtml,
)?.[1];
assert.ok(markerClientAsset, "expected the Change Marker client bundle");
const markerClientScript = await readFile(
  path.join(assetDirectory, markerClientAsset),
  "utf8",
);
const markerWorkerAsset = /processor\.worker-[A-Za-z\d_-]+\.js/u.exec(
  markerClientScript,
)?.[0];
assert.ok(markerWorkerAsset, "expected the Change Marker worker reference");
assert.ok(
  workerAssets.includes(markerWorkerAsset),
  "expected the referenced Change Marker worker bundle to exist",
);
for (const name of [markerClientAsset, markerWorkerAsset]) {
  const source = await readFile(path.join(assetDirectory, name), "utf8");
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|indexedDB|serviceWorker|document\.cookie/iu,
    `expected ${name} to avoid persistent browser storage`,
  );
}

const pdfClientAsset = /src="\/_astro\/([^"/]*PdfToMarkdownTool[^"/]*\.js)"/u.exec(
  pdfHtml,
)?.[1];
assert.ok(pdfClientAsset, "expected the PDF to Markdown client bundle");
const pdfClientScript = await readFile(
  path.join(assetDirectory, pdfClientAsset),
  "utf8",
);
const browserPdfJsAsset = /\.\/([^"'`]*browser-pdfjs[^"'`]*\.js)/u.exec(
  pdfClientScript,
)?.[1];
assert.ok(browserPdfJsAsset, "expected the PDF client to lazy-load its PDF.js adapter");
assert.ok(
  assetNames.includes(browserPdfJsAsset),
  "expected the lazy PDF.js adapter bundle to exist",
);
const browserPdfJsScript = await readFile(
  path.join(assetDirectory, browserPdfJsAsset),
  "utf8",
);
const pdfWorkerAsset = /\/_astro\/(pdf\.worker\.min[.-][A-Za-z\d_-]+\.mjs)/u.exec(
  browserPdfJsScript,
)?.[1];
assert.ok(pdfWorkerAsset, "expected a same-origin PDF.js module worker reference");
assert.ok(
  assetNames.includes(pdfWorkerAsset),
  "expected the referenced PDF.js module worker asset to exist",
);
assert.equal(
  assetNames.filter((name) => /^pdf\.worker\.min[.-][A-Za-z\d_-]+\.mjs$/u.test(name)).length,
  1,
  "expected exactly one emitted PDF.js module worker",
);
for (const name of [pdfClientAsset, browserPdfJsAsset, pdfWorkerAsset]) {
  const source = await readFile(path.join(assetDirectory, name), "utf8");
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|indexedDB|serviceWorker|document\.cookie/iu,
    `expected ${name} to avoid persistent browser storage`,
  );
}

const zoomClientAsset = /src="\/_astro\/([^"/]*ZoomTranscriptConverterTool[^"/]*\.js)"/u.exec(
  zoomHtml,
 )?.[1];
assert.ok(zoomClientAsset, "expected the Zoom transcript client bundle");
const zoomClientScript = await readFile(path.join(assetDirectory, zoomClientAsset), "utf8");
const zoomDocxChunk = /\.\/(dist\.[A-Za-z\d_-]+\.js)/u.exec(zoomClientScript)?.[1];
assert.ok(zoomDocxChunk, "expected the Zoom client to lazy-load a same-origin DOCX chunk");
assert.ok(assetNames.includes(zoomDocxChunk), "expected the lazy DOCX chunk to be emitted");
const zoomDocxChunkScript = await readFile(path.join(assetDirectory, zoomDocxChunk), "utf8");
assertZoomDocxVendorPolicy(zoomDocxChunkScript); // localStorage compatibility probe is read-only; console paths are dormant vendor diagnostics.
assert.doesNotMatch(zoomClientScript, /localStorage|sessionStorage|indexedDB|serviceWorker|document\.cookie/u, "expected the Zoom client implementation to avoid persistent browser storage");
assert.doesNotMatch(zoomClientScript, /fetch\s*\(|XMLHttpRequest|sendBeacon|console\.(?:log|info|warn|error)/iu, "expected the Zoom client implementation to avoid network and logging APIs");

const builtRoutes = [
  "404.html",
  "fun/index.html",
  "index.html",
  "latex-flattener/index.html",
  "publications/index.html",
  "sing/index.html",
  "singing/index.html",
  "survey/index.html",
  "tools/change-marker/index.html",
  "tools/index.html",
  "tools/pdf-to-markdown/index.html",
  "tools/zoom-transcript-converter/index.html",
].sort();
const passthroughHtmlRoutes = new Set(
  (await readdir(path.resolve("public"), { recursive: true }))
    .filter((route) => route.endsWith(".html"))
    .map((route) => route.split(path.sep).join("/")),
);
const generatedHtmlRoutes = (await readdir(path.resolve("dist"), { recursive: true }))
  .filter((route) => route.endsWith(".html"))
  .map((route) => route.split(path.sep).join("/"))
  .filter((route) => !passthroughHtmlRoutes.has(route))
  .sort();
assert.deepEqual(
  generatedHtmlRoutes,
  builtRoutes,
  "expected exactly the static HTML routes",
);

assert.match(legacyHtml, /url=\/tools\//u);
assert.match(legacyHtml, /window\.location\.replace\([`'"]\/tools\/[`'"]\)/u);
assert.doesNotMatch(legacyHtml, /window\.location\.(?:search|hash)/u);
assert.doesNotMatch(legacyHtml, /data-latex-flattener(?:[=\s>])/u);
assert.doesNotMatch(legacyHtml, /googletagmanager|gtag\s*\(/iu);

console.log("Tools production page checks passed for all static pages.");
