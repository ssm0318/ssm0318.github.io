import assert from "node:assert/strict";
import test from "node:test";

import { CHANGE_LIMITS } from "../../src/lib/latex-change-marker/constants.mjs";
import { compareLatexDocuments } from "../../src/lib/latex-change-marker/compare.mjs";

function words(prefix, count, start = 0) {
  return Array.from({ length: count }, (_, index) => `${prefix}${String.fromCharCode(97 + ((start + index) % 26))}${String.fromCharCode(97 + (Math.floor((start + index) / 26) % 26))}`);
}

test("classification distinguishes a minor insertion, changed number, and new sentence", () => {
  const review = compareLatexDocuments(
    "The model is robust. A result was 4.",
    "The model is highly robust. A result was 5. A new claim follows.",
  );

  assert.deepEqual(review.changes.map(({ autoCategory }) => autoCategory), [
    "minor",
    "substantial",
    "substantial",
  ]);
  assert.equal(review.changes[0].excerpt.includes("highly robust"), true);
  assert.equal(review.changes[0].category, "minor");
  assert.equal(review.changes[1].flags.number, true);
  assert.deepEqual(review.changes.map(({ id }) => id), [
    "change-0001",
    "change-0002",
    "change-0003",
  ]);
});

test("deletion-only revisions produce no review records", () => {
  const review = compareLatexDocuments(
    "Keep this sentence. Delete this sentence.",
    "Keep this sentence.",
  );

  assert.deepEqual(review.changes, []);
  assert.equal(review.stats.total, 0);
});

test("classification treats punctuation and spelling edits as minor", () => {
  const review = compareLatexDocuments(
    "A carefully written, sentence remains clear.",
    "A carefully writen; sentence remains clear.",
  );

  assert.deepEqual(review.changes.map(({ autoCategory }) => autoCategory), ["minor"]);
  const [{ phraseRange }] = review.changes;
  assert.equal(
    "A carefully writen; sentence remains clear.".slice(phraseRange.start, phraseRange.end),
    "writen;",
  );
});

test("classification protects citations, references, math, headings, and numbers", () => {
  const cases = [
    [String.raw`See \cite{old} for support.`, String.raw`See \cite{new} for support.`, "citation"],
    [String.raw`See \ref{old} for support.`, String.raw`See \ref{new} for support.`, "reference"],
    [String.raw`The value is $x+1$.`, String.raw`The value is $x+2$.`, "math"],
    [String.raw`\section{Old concise title}`, String.raw`\section{New concise title}`, "heading"],
    ["The value is 10.", "The value is 11.", "number"],
  ];

  for (const [original, revised, flag] of cases) {
    const review = compareLatexDocuments(original, revised);
    assert.equal(review.changes.length, 1, flag);
    assert.equal(review.changes[0].autoCategory, "substantial", flag);
    assert.equal(review.changes[0].flags[flag], true, flag);
    const { sentenceRange } = review.changes[0];
    assert.equal(revised.slice(sentenceRange.start, sentenceRange.end).length > 0, true);
  }
});

test("classification marks a low-similarity rewrite as substantial", () => {
  const revised = "Fresh evidence overturns every premise completely.";
  const review = compareLatexDocuments(
    "Prior models support a narrow conclusion cautiously.",
    revised,
  );

  assert.equal(review.changes.length, 1);
  assert.equal(review.changes[0].autoCategory, "substantial");
  assert.equal(
    revised.slice(review.changes[0].phraseRange.start, review.changes[0].phraseRange.end),
    revised,
  );
});

test("classification uses inclusive 0.65 similarity and 35-percent boundaries", () => {
  const shared = words("shared", 13);
  const oldChanged = words("old", 7);
  const newChanged = words("new", 7);
  const atBoundary = compareLatexDocuments(
    `${oldChanged.concat(shared).join(" ")}.`,
    `${newChanged.concat(shared).join(" ")}.`,
  );
  const overBoundary = compareLatexDocuments(
    `${words("old", 8).concat(words("shared", 12)).join(" ")}.`,
    `${words("new", 8).concat(words("shared", 12)).join(" ")}.`,
  );

  assert.equal(atBoundary.changes[0].autoCategory, "minor");
  assert.equal(overBoundary.changes[0].autoCategory, "substantial");
});

test("classification includes 12 changed words and rejects 13", () => {
  const twelve = compareLatexDocuments(
    `${words("old", 12).concat(words("shared", 24)).join(" ")}.`,
    `${words("new", 12).concat(words("shared", 24)).join(" ")}.`,
  );
  const thirteen = compareLatexDocuments(
    `${words("old", 13).concat(words("shared", 27)).join(" ")}.`,
    `${words("new", 13).concat(words("shared", 27)).join(" ")}.`,
  );

  assert.equal(twelve.changes[0].autoCategory, "minor");
  assert.equal(thirteen.changes[0].autoCategory, "substantial");
});

test("new paragraphs and sentences are substantial", () => {
  const review = compareLatexDocuments(
    "An existing sentence.",
    "An existing sentence. A new sentence.\n\nA new paragraph.",
  );

  assert.deepEqual(review.changes.map(({ autoCategory }) => autoCategory), [
    "substantial",
    "substantial",
  ]);
});

test("a new sentence does not steal the match from a nearby light rewrite", () => {
  const revised =
    "Entirely new unrelated sentence. Existing wording is very clear. Anchor stays same.";
  const review = compareLatexDocuments(
    "Existing wording is clear. Anchor stays same.",
    revised,
  );

  assert.deepEqual(review.changes.map(({ autoCategory }) => autoCategory), [
    "substantial",
    "minor",
  ]);
  assert.equal(
    revised.slice(
      review.changes[1].phraseRange.start,
      review.changes[1].phraseRange.end,
    ),
    "very",
  );
});

test("edit-block ties keep the light rewrite nearest the trailing anchor", () => {
  const revised =
    "Existing wording is clear today. Existing wording is very clear. Anchor stays same.";
  const review = compareLatexDocuments(
    "Existing wording is clear. Anchor stays same.",
    revised,
  );

  assert.deepEqual(review.changes.map(({ autoCategory }) => autoCategory), [
    "substantial",
    "minor",
  ]);
  assert.equal(
    revised.slice(
      review.changes[1].phraseRange.start,
      review.changes[1].phraseRange.end,
    ),
    "very",
  );
});

test("edit-block pairing finds the best monotone set of nearby rewrites", () => {
  const original =
    "Alpha beta gamma delta epsilon zeta eta theta. Alpha beta gamma delta epsilon zeta eta theta iota kappa. Anchor stays same.";
  const revised =
    "Unrelated sentence completely. Alpha beta gamma delta epsilon zeta eta theta iota lambda. Alpha beta gamma delta epsilon zeta eta theta iota kappa mu. Anchor stays same.";
  const review = compareLatexDocuments(original, revised);

  assert.deepEqual(review.changes.map(({ autoCategory }) => autoCategory), [
    "substantial",
    "minor",
    "minor",
  ]);
});

test("comparison shares one frontier budget across each hierarchy stage", () => {
  assert.throws(
    () =>
      compareLatexDocuments("Alpha. Beta.", "alpha. beta.", {
        maxOperations: 1,
      }),
    (error) => error?.code === "comparison_operation_limit",
  );
});

test("comparison charges token-map work inside candidate-pair scoring", () => {
  const text = words("token", 20).join(" ");
  assert.throws(
    () =>
      compareLatexDocuments(`${text}.`, `${text}!`, {
        maxOperations: 10,
      }),
    (error) => error?.code === "comparison_operation_limit",
  );
});

test("adjacent revised operations coalesce and substantial overlaps merge", () => {
  const adjacent = compareLatexDocuments(
    "A carefully drafted, concise claim remains.",
    "A thoughtfully written; short claim remains.",
  );
  const overlapping = compareLatexDocuments(
    "Values 1 and 2 remain stable.",
    "Values 3 and 4 remain stable.",
  );

  assert.equal(adjacent.changes.length, 1);
  assert.equal(overlapping.changes.length, 1);
  assert.equal(overlapping.changes[0].flags.number, true);
});

test("comparison output and revised-order IDs are frozen and deterministic", () => {
  const original = "First is calm. Second is clear.";
  const revised = "First is very calm. Second is quite clear.";
  const first = compareLatexDocuments(original, revised);
  const second = compareLatexDocuments(original, revised);

  assert.deepEqual(first, second);
  assert.deepEqual(first.changes.map(({ id }) => id), ["change-0001", "change-0002"]);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(first.changes.every(Object.isFrozen), true);
});

test("identical and empty documents have no markable changes", () => {
  assert.deepEqual(compareLatexDocuments("", "").changes, []);
  assert.deepEqual(
    compareLatexDocuments("Identical visible text.", "Identical visible text.").changes,
    [],
  );
});

test("comparison stops before adding review change 2,001", () => {
  assert.equal(CHANGE_LIMITS.reviewChanges, 2_000);
  const revised = Array.from(
    { length: CHANGE_LIMITS.reviewChanges + 1 },
    (_, index) => `New claim ${index}.`,
  ).join(" ");

  assert.throws(
    () => compareLatexDocuments("", revised),
    (error) => error?.code === "comparison_change_limit",
  );
});

test("excerpts are capped at 320 Unicode code points", () => {
  assert.equal(CHANGE_LIMITS.excerptCodePoints, 320);
  const context = `Start ${"😀 ".repeat(220)}`;
  const review = compareLatexDocuments(`${context}old.`, `${context}new.`);

  assert.ok([...review.changes[0].excerpt].length <= CHANGE_LIMITS.excerptCodePoints);
});
