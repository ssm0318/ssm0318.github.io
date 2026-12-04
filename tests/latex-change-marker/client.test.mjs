import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  clearOtherSource,
  createChangeMarkerRunLifecycle,
  createDownloadLifecycle,
  createReviewModel,
  markerProgressLabel,
  markerReviewWarnings,
  markerWorkerErrorMessage,
} from "../../src/lib/latex-change-marker/client.mjs";

function changes(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `change-${String(index + 1).padStart(4, "0")}`,
    autoCategory: index % 2 === 0 ? "minor" : "substantial",
    category: index % 2 === 0 ? "minor" : "substantial",
    excerpt: `Excerpt ${index + 1}`,
  }));
}

test("client lifecycle permits one active comparison and invalidates stale work", () => {
  const lifecycle = createChangeMarkerRunLifecycle();
  const first = lifecycle.begin();
  assert.equal(typeof first, "number");
  assert.equal(lifecycle.begin(), null);
  assert.equal(lifecycle.isCurrent(first), true);

  lifecycle.cancel();
  const second = lifecycle.begin();
  assert.notEqual(second, first);
  assert.equal(lifecycle.isCurrent(first), false);
  assert.equal(lifecycle.finish(first), false);
  assert.equal(lifecycle.finish(second), true);
});

test("selecting a link or ZIP clears the other source only on that side", () => {
  const original = { urlInput: { value: "link" }, fileInput: { value: "zip" } };
  const revised = { urlInput: { value: "revised" }, fileInput: { value: "file" } };

  clearOtherSource(original, "url");
  assert.equal(original.urlInput.value, "link");
  assert.equal(original.fileInput.value, "");
  assert.equal(revised.fileInput.value, "file");

  original.fileInput.value = "new.zip";
  clearOtherSource(original, "file");
  assert.equal(original.urlInput.value, "");
  assert.equal(original.fileInput.value, "new.zip");
});

test("review model batches 100 records, filters effective categories, and tracks overrides", () => {
  const model = createReviewModel(changes(205));
  assert.equal(model.visible().items.length, 100);
  assert.equal(model.visible().hasMore, true);
  model.showMore();
  assert.equal(model.visible().items.length, 200);

  model.setFilter("minor");
  assert.equal(model.visible().items.length, 100);
  assert.equal(model.visible().items.every(({ category }) => category === "minor"), true);
  model.setOverride("change-0001", "ignore");
  assert.equal(model.overrides.get("change-0001"), "ignore");
  assert.equal(model.counts().ignored, 1);
  assert.equal(model.counts().minor, 102);
  model.setFilter("ignore");
  assert.deepEqual(model.visible().items.map(({ id }) => id), ["change-0001"]);
  model.setOverride("change-0001", "minor");
  assert.equal(model.overrides.has("change-0001"), false);
});

test("review model rejects unknown identifiers, categories, and filters", () => {
  const model = createReviewModel(changes(2));
  assert.throws(() => model.setOverride("missing", "minor"), /Unknown change/u);
  assert.throws(() => model.setOverride("change-0001", "other"), /category/u);
  assert.throws(() => model.setFilter("other"), /filter/u);
});

test("progress labels identify the side without including submitted values", () => {
  const label = markerProgressLabel({
    side: "original",
    stage: "consolidation",
    path: "private/source-name.tex",
    url: "https://www.overleaf.com/read/SECRET#HASH",
  });
  assert.match(label, /Original/u);
  assert.match(label, /consolidat/iu);
  assert.doesNotMatch(label, /private|SECRET|HASH|overleaf\.com/u);
});

test("comparison progress does not mislabel the work as one project side", () => {
  const label = markerProgressLabel({ stage: "comparison" });
  assert.match(label, /Comparing/iu);
  assert.doesNotMatch(label, /Original|Revised/u);
});

test("worker errors identify the project side when one is available", () => {
  assert.equal(
    markerWorkerErrorMessage({
      side: "revised",
      error: { message: "No usable LaTeX root document was found." },
    }),
    "Revised project: No usable LaTeX root document was found.",
  );
  assert.equal(
    markerWorkerErrorMessage({ error: { message: "Comparison failed." } }),
    "Comparison failed.",
  );
});

test("review warnings retain their project or comparison labels", () => {
  assert.deepEqual(
    markerReviewWarnings({
      original: { warnings: [{ message: "Missing figure" }] },
      revised: { warnings: [{ code: "dynamic_include" }] },
      warnings: [{ message: "Alignment note" }],
    }),
    [
      "Original: Missing figure",
      "Comparison: Alignment note",
      "Revised: dynamic_include",
    ],
  );
});

test("download lifecycle revokes replaced and reset object URLs", () => {
  const revoked = [];
  let counter = 0;
  const lifecycle = createDownloadLifecycle({
    createObjectURL: () => `blob:download-${++counter}`,
    revokeObjectURL: (value) => revoked.push(value),
  });
  assert.equal(lifecycle.replace(new Blob(["one"])), "blob:download-1");
  assert.equal(lifecycle.replace(new Blob(["two"])), "blob:download-2");
  assert.deepEqual(revoked, ["blob:download-1"]);
  lifecycle.clear();
  assert.deepEqual(revoked, ["blob:download-1", "blob:download-2"]);
});

test("client source avoids persistent storage and HTML-string excerpt rendering", async () => {
  const source = await readFile(
    new URL("../../src/lib/latex-change-marker/client.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|indexedDB|serviceWorker|document\.cookie/iu,
  );
  assert.doesNotMatch(source, /\.innerHTML\s*=/u);
  assert.match(source, /textContent/u);
});
