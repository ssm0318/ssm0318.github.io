import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (relativePath) =>
  JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8"));

const talks = readJson("src/data/talks.json");

assert.equal(talks.length, 7, "talks should include five invited talks plus two guest lectures");
assert.equal(
  talks.filter((entry) => entry.kind === "Guest lecture").length,
  2,
  "guest lectures should be included under talks",
);
assert.ok(
  talks.some((entry) => entry.abstract?.includes("Social media has become a lightning rod")),
  "USC MASTS talk abstract should be included",
);

const builtHomePath = path.join(root, "dist", "index.html");
const builtPublicationsPath = path.join(root, "dist", "publications", "index.html");
const builtSingingPath = path.join(root, "dist", "fun", "index.html");
if (fs.existsSync(builtHomePath)) {
  const html = fs.readFileSync(builtHomePath, "utf8");
  const talksIndex = html.indexOf('id="talks-teaching"');
  const publicationsIndex = html.indexOf('id="publications"');
  assert.match(html, /id="talks-teaching"/, "home page should render the talks section");
  assert.match(html, /Peer-reviewed, full papers only/, "full-paper filter should use the clearer label");
  assert.doesNotMatch(html, /data-filter=|publication-filter-tabs|Core ideas/u, "publication scope tabs should be removed");
  assert.doesNotMatch(html, /Full peer-reviewed only/, "full-paper filter should not use the old label");
  assert.ok(talksIndex >= 0 && publicationsIndex > talksIndex, "talks should appear before publications on the home page");
  assert.match(html, /Selected Talks/, "talks section should use the selected talks heading");
  assert.doesNotMatch(html, /job-market-banner|I'?m on the job market|currently seeking postdoctoral positions/u, "job-market banner should be removed");
  assert.doesNotMatch(html, /Designing Social Media Futures \(INFO 498C\)/u, "course bullet should be removed from the home page");
  assert.doesNotMatch(html, /linkedin\.com|LinkedIn/u, "home page should not include LinkedIn links");
  assert.match(html, /<nav class="site-navigation"[^>]*aria-label="Primary"/u, "home page should render primary navigation");
  assert.match(html, /href="\/publications\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>Publications<\/a>/u, "home navigation should open publications in a new tab safely");
  assert.match(html, /href="\/tools\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>Tools<\/a>/u, "home navigation should open tools in a new tab safely");
  assert.match(html, /href="\/fun\/"[^>]*aria-label="Singing"[^>]*title="Singing"[^>]*>♪♫♪<\/a>/u, "home navigation should restore the singing link");
  assert.doesNotMatch(html, /I also welcome collaborations, and I always enjoy sharing my research/, "job-market banner should not use the old talks wording");
  assert.doesNotMatch(html, /selected-talks/, "selected talks dropdown should be removed");
  assert.doesNotMatch(html, /id="teaching-title"/, "standalone teaching section should be removed");
  assert.match(html, /Is Social Media Doomed\? Lessons from Field Deployment/, "INFO 498 guest lecture should render under talks");
  assert.match(html, /Hopeful by Design: Design Thinking in the Everyday Life of a PhD/, "INSC 573 guest lecture should render under talks");
  assert.doesNotMatch(html, /I am always open to in-person or remote talk opportunities/, "talk opportunity availability should not render below selected talks");
  assert.match(html, /Social media has become a lightning rod/, "USC MASTS abstract should render");
}

if (fs.existsSync(builtPublicationsPath)) {
  const html = fs.readFileSync(builtPublicationsPath, "utf8");
  assert.match(html, /Peer-reviewed, full papers only/, "publications page should retain the full-paper checkbox");
  assert.doesNotMatch(html, /data-filter=|publication-filter-tabs|Core ideas/u, "publications page should not include publication scope tabs");
  assert.doesNotMatch(html, /linkedin\.com|LinkedIn/u, "publications page should not include LinkedIn links");
  assert.match(html, /href="\/publications\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*aria-current="page"[^>]*>Publications<\/a>/u, "publications navigation should mark its link current and open it separately");
  assert.match(html, /href="\/tools\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>Tools<\/a>/u, "publications navigation should open tools in a new tab safely");
  assert.match(html, /href="\/fun\/"[^>]*aria-label="Singing"[^>]*title="Singing"[^>]*>♪♫♪<\/a>/u, "publications navigation should include the singing link");
}

if (fs.existsSync(builtSingingPath)) {
  const html = fs.readFileSync(builtSingingPath, "utf8");
  assert.equal(
    (html.match(/<a class="wordmark" href="\/">JaeWon Kim<\/a>/gu) ?? []).length,
    1,
    "singing page should render only the shared JaeWon Kim header link",
  );
}

console.log(`Verified ${talks.length} talks, including ${talks.filter((entry) => entry.kind === "Guest lecture").length} guest lectures.`);
