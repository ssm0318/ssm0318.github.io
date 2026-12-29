import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const redirectsPath = path.join(root, "src/data/redirects.json");
const notFoundPath = path.join(root, "dist/404.html");

const redirects = JSON.parse(fs.readFileSync(redirectsPath, "utf8"));
const notFoundHtml = fs.readFileSync(notFoundPath, "utf8");

const expectedRedirects = {
  "/3456": "/",
  "/justparty/": "/justparty.html",
  "/news/": "/",
  "/publications.html": "/publications/",
  "/research/": "/#publications",
  "/survey": "/survey.html",
  "/survey/": "/survey.html",
  "/assets/pdf/bereal_paper.pdf": "/assets/pdf/cscw24-bereal_paper.pdf",
  "/assets/pdf/bereal_slides.pdf": "/assets/pdf/cscw24-bereal_slides.pdf",
  "/assets/pdf/fear_paper.pdf": "/assets/pdf/cscw25-fear_paper.pdf",
  "/assets/pdf/hope_slides.pdf": "/assets/pdf/cscw25-hope_slides.pdf",
  "/assets/pdf/positech2025_paper.pdf": "/assets/pdf/cscw25-hope_paper.pdf",
  "/assets/pdf/trust_paper.pdf": "/assets/pdf/soups25-trust_paper.pdf",
};

const expectedPdfAliases = Object.fromEntries(
  Object.entries(expectedRedirects).filter(([from]) => from.startsWith("/assets/pdf/")),
);

for (const [from, to] of Object.entries(expectedRedirects)) {
  assert.equal(redirects[from], to, `${from} should redirect to ${to}`);
  assert.match(notFoundHtml, new RegExp(JSON.stringify(from).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `404 output should include ${from}`);
}

for (const [from, to] of Object.entries(expectedPdfAliases)) {
  const fromPath = path.join(root, "dist", from);
  const toPath = path.join(root, "dist", to);
  assert.ok(fs.existsSync(fromPath), `${from} should be generated as a PDF alias`);
  assert.equal(fs.statSync(fromPath).size, fs.statSync(toPath).size, `${from} should match ${to}`);
}

assert.equal(redirects["/sing.html"], "/fun/");
assert.equal(redirects["/singing.html"], "/fun/");

const surveyPage = path.join(root, "dist/survey.html");
assert.ok(fs.existsSync(surveyPage), "The public Zeoni survey should be published at /survey.html");
const surveyHtml = fs.readFileSync(surveyPage, "utf8");
assert.match(surveyHtml, /<title>zeoni survey<\/title>/i);
const surveyAlias = fs.readFileSync(path.join(root, "dist/survey/index.html"), "utf8");
assert.match(surveyAlias, /href="\/survey\.html"/, "/survey/ should lead to the Zeoni survey");
const narration = new Set(surveyHtml.match(/assets\/audio\/(?:survey\/[\w.-]+|descriptor-map-reading\.[\w-]+)\.mp3/g));
assert.ok(narration.size > 0, "The survey should include narration");
for (const asset of narration) {
  assert.ok(fs.existsSync(path.join(root, "dist", asset)), `The survey's audio should be published: ${asset}`);
}

assert.doesNotMatch(notFoundHtml, /googletagmanager\.com\/gtag\/js/, "404 page should not load Google Analytics");
assert.doesNotMatch(notFoundHtml, /gtag\("config"/, "404 page should not send a GA page_view");
assert.match(notFoundHtml, /<meta name="robots" content="noindex">/, "404 page should be noindex");
assert.match(notFoundHtml, /const fallbackTarget = "\/"/, "404 page should redirect unknown paths home");
assert.match(notFoundHtml, /window\.location\.replace/, "404 page should redirect instead of showing Page not found");
