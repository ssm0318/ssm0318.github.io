import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicationsPath = path.join(root, "src", "data", "publications.json");
const publications = JSON.parse(fs.readFileSync(publicationsPath, "utf8"));

const expectedFullPaperIds = [
  "ryu2025stigmatized",
  "wolfe2025needsconscious",
  "soups25-kim-trust",
  "dangol2025mentalmodels",
  "kim2025dysfunctionalfear",
  "davis2025emotions",
  "kim2024bereal",
  "chordia2024-safety",
  "Landesman-2024-IInstagram-j",
];

const fullPaperIds = publications
  .filter((publication) => publication.fullPaper)
  .map((publication) => publication.id);

assert.deepEqual(
  fullPaperIds,
  expectedFullPaperIds,
  "full-paper filter should include exactly the nine peer-reviewed full papers",
);

console.log(`Verified ${fullPaperIds.length} full peer-reviewed papers.`);
