import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const outputDirectory = path.resolve("dist/tools");
const html = await readFile(path.join(outputDirectory, "index.html"), "utf8");
const homeHtml = await readFile(path.resolve("dist/index.html"), "utf8");

assert.doesNotMatch(html, /googletagmanager|gtag\s*\(/iu);
assert.match(homeHtml, /googletagmanager|gtag\s*\(/iu);
assert.match(html, /LaTeX Project Flattener/u);
assert.doesNotMatch(html, /One paper\. Three clean pieces\./u);
assert.doesNotMatch(html, /dependency-stitch/u);
assert.doesNotMatch(html, /01 \/ SOURCE|02 \/ PROCESS|03 \/ OUTPUT/u);
assert.match(html, /Paste a public Overleaf view link/u);
assert.match(html, /type="file"[^>]*accept="\.zip,application\/zip"/u);
assert.match(html, /<label[^>]*for="overleaf-url"/u);
assert.doesNotMatch(html, /<form\b/iu);
const overleafInput = html.match(/<input[^>]*id="overleaf-url"[^>]*>/u)?.[0];
assert.ok(overleafInput, "expected the public-link input in the production page");
assert.doesNotMatch(overleafInput, /\bname\s*=/iu);
assert.match(html, /<button[^>]*type="button"[^>]*data-import-button/u);
assert.match(html, /role="status"[^>]*aria-live="polite"/u);
assert.match(html, /role="alert"[^>]*aria-live="assertive"/u);
assert.match(html, /No project files or links are stored/u);
assert.match(html, /ZIP upload still works/u);
assert.match(html, /Include referenced assets/u);
assert.match(html, /Omit figures and media/u);
assert.match(html, /Choose the main document/u);
assert.match(html, /data-root-cancel[^>]*data-reset/u);
assert.match(html, /data-root-panel[^>]*aria-live="polite"/u);
assert.match(html, /id="root-title"[^>]*tabindex="-1"/u);
assert.match(html, /<fieldset[^>]*data-root-options[^>]*aria-labelledby="root-title"/u);
assert.match(html, /data-result[^>]*aria-live="polite"/u);
assert.match(html, /id="result-title"[^>]*tabindex="-1"/u);

for (const hook of [
  "summary-input",
  "summary-output",
  "summary-root",
  "summary-root-reason",
  "summary-sources",
  "summary-bib-files",
  "summary-bibliography",
  "summary-identical",
  "summary-conflicts",
  "summary-attachments",
  "summary-renamed",
  "summary-omitted",
  "summary-unresolved",
  "source-paths",
  "bibliography-paths",
  "attachment-paths",
]) {
  assert.match(html, new RegExp(`data-${hook}(?:[=\\s>])`, "u"));
}

const assets = await readdir(path.resolve("dist/_astro"));
const clientAsset = [...html.matchAll(/<script[^>]*src="\/_astro\/([^"]+\.js)"/gu)]
  .map((match) => match[1])
  .find((name) => assets.includes(name));
assert.ok(clientAsset, "expected the production page to load a client module");
const client = await readFile(path.resolve("dist/_astro", clientAsset), "utf8");
assert.match(client, /processor\.worker/u);
assert.match(client, /JSON\.stringify\(\{url:/u);
assert.match(client, /addEventListener\([`'"]click[`'"]/u);
assert.match(client, /addEventListener\([`'"]keydown[`'"]/u);
assert.match(client, /[`'"]Enter[`'"]/u);
assert.match(client, /credentials:[`'"]omit[`'"]/u);
assert.match(client, /x-project-root/u);
assert.equal(
  assets.some((name) => /^processor\.worker-.*\.js$/u.test(name)),
  true,
  "expected the worker to be emitted as a separate production asset",
);
assert.doesNotMatch(client, /localStorage|sessionStorage|indexedDB|document\.cookie/iu);

console.log("LaTeX flattener production page checks passed.");
