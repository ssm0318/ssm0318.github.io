import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const componentPath = new URL("../../src/components/ZoomTranscriptConverterTool.astro", import.meta.url);
const pagePath = new URL("../../src/pages/tools/zoom-transcript-converter/index.astro", import.meta.url);
const clientPath = new URL("../../src/lib/zoom-transcript-converter/client.mjs", import.meta.url);
const checkerPath = new URL("../../scripts/test-tools-pages.mjs", import.meta.url);

test("Zoom transcript Tools source exposes the accessible local-only workbench contract", async () => {
  const [component, page, client] = await Promise.all([readFile(componentPath, "utf8"), readFile(pagePath, "utf8"), readFile(clientPath, "utf8")]);
  for (const expected of [
    "data-zoom-transcript-converter", 'accept=".vtt,.txt,text/vtt,text/plain"', "multiple", "data-file-ledger",
    'name="output-format" value="docx" checked', 'name="output-format" value="txt"', 'name="output-format" value="both"',
    "data-anonymize checked", "data-preserved-names", "data-merge-speakers checked", "data-include-timestamps checked",
    "Convert transcripts", "Your transcripts and cleaned files stay in this tab and are not stored.",
    "data-result-failures", "data-result-failure-list", "data-preview-heading",
  ]) assert.ok(component.includes(expected), `expected ${expected}`);
  assert.match(page, /activeTool="zoom-transcript-converter"/u);
  assert.doesNotMatch(component, /<form(?:[\s>])/iu);
  for (const source of [component, client]) {
    assert.doesNotMatch(source, /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML/iu);
    assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie|serviceWorker|fetch\s*\(|XMLHttpRequest|sendBeacon|console\.(?:log|info|warn|error)/iu);
    assert.doesNotMatch(source, /https?:\/\//iu);
  }
  assert.match(client, /textContent/u);
  assert.match(client, /replaceChildren/u);
  assert.match(component, /<h3[^>]*data-preview-heading[^>]*>Preview<\/h3>/u);
});

test("production checker uses a narrow documented policy for the lazy DOCX vendor chunk", async () => {
  const checker = await readFile(checkerPath, "utf8");
  assert.match(checker, /ZOOM_DOCX_VENDOR_POLICY/u);
  assert.match(checker, /function assertZoomDocxVendorPolicy/u);
  assert.match(checker, /localStorage compatibility probe/u);
  assert.match(checker, /throwDeprecation/u);
  assert.match(checker, /traceDeprecation/u);
  assert.match(checker, /setItem|removeItem|clear/u);
  assert.match(checker, /transcript-adjacent console/u);
});
