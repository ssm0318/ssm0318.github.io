import assert from "node:assert/strict";
import test from "node:test";

import { mergeBibliographies } from "../../src/lib/latex-flattener/bibliography.mjs";

function positions(text, needles) {
  return needles.map((needle) => text.indexOf(needle));
}

test("returns an explanatory empty bibliography result", () => {
  assert.deepEqual(mergeBibliographies([]), {
    text: "% No bibliography entries.\n",
    entryCount: 0,
    identicalDuplicates: 0,
    conflicts: [],
    warnings: [],
  });

  assert.deepEqual(
    mergeBibliographies([
      { path: "empty.bib", text: "  \n\t" },
      { path: "also-empty.bib", text: "" },
    ]),
    {
      text: "% No bibliography entries.\n",
      entryCount: 0,
      identicalDuplicates: 0,
      conflicts: [],
      warnings: [],
    },
  );
});

test("parses balanced braced and parenthesized entries with nested and quoted values", () => {
  const braced = String.raw`@article{nested,
  title = {A {Deeply {Nested}} Title},
  note = "quoted } and ) characters with an escaped \" quote"
}`;
  const parenthesized = String.raw`@book(parenthesized,
  title = "A (Parenthesized) Title",
  note = {Braces {remain balanced} here}
)`;

  const result = mergeBibliographies([
    { path: "balanced.bib", text: `${braced}\n\n${parenthesized}` },
  ]);

  assert.equal(result.entryCount, 2);
  assert.equal(result.text.includes(braced), true);
  assert.equal(result.text.includes(parenthesized), true);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.warnings, []);
});

test("preserves comments, strings, preambles, and citation entries in encounter order", () => {
  const result = mergeBibliographies([
    {
      path: "first.bib",
      text: `% database header
@string{journal = "Journal One"}
@article{first, title={First}}
@preamble{"first preamble"}`,
    },
    {
      path: "second.bib",
      text: `@comment{keep this database note}
@book{second, title="Second"}
@preamble("second preamble")`,
    },
  ]);

  const ordered = positions(result.text, [
    "% database header",
    '@string{journal = "Journal One"}',
    "@article{first, title={First}}",
    "@preamble{\"first preamble\"}",
    "@comment{keep this database note}",
    '@book{second, title="Second"}',
    '@preamble("second preamble")',
  ]);

  assert.equal(ordered.every((position) => position >= 0), true);
  assert.deepEqual(ordered, [...ordered].sort((left, right) => left - right));
  assert.equal(result.entryCount, 2);
  assert.equal(result.identicalDuplicates, 0);
});

test("ignores entry-looking text inside percent comments", () => {
  const result = mergeBibliographies([
    {
      path: "comments.bib",
      text: `% @article{disabled, title={Do not activate}}
@article{active, title={Use this}}`,
    },
  ]);

  assert.equal(result.entryCount, 1);
  assert.match(result.text, /% @article\{disabled/);
  assert.match(result.text, /@article\{active/);
});

test("does not treat an escaped percent outside entries as a line comment", () => {
  const result = mergeBibliographies([
    {
      path: "escaped-percent.bib",
      text: String.raw`\% retained text @article{active, title={Use this}}`,
    },
  ]);

  assert.equal(result.entryCount, 1);
  assert.match(result.text, /@article\{active/);
});

test("preserves a malformed unbalanced entry as raw text", () => {
  const malformed = "@article{broken, title={Still open}";
  const result = mergeBibliographies([
    { path: "malformed.bib", text: malformed },
  ]);

  assert.equal(result.text, `${malformed}\n`);
  assert.equal(result.entryCount, 0);
  assert.equal(result.identicalDuplicates, 0);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.warnings, []);
});

test("ignores percent line comments while deriving citation keys", () => {
  const result = mergeBibliographies([
    { path: "plain.bib", text: "@article{same, title={One}}" },
    {
      path: "commented.bib",
      text: `@article{% before the key
same % after the key
, title={One}}`,
    },
  ]);

  assert.equal(result.entryCount, 1);
  assert.equal(result.identicalDuplicates, 1);
  assert.deepEqual(result.conflicts, []);
});

test("ignores percent line comments while deriving string symbols", () => {
  const result = mergeBibliographies([
    { path: "plain.bib", text: '@string{journal = "Journal One"}' },
    {
      path: "commented.bib",
      text: `@string{% before the symbol
journal % after the symbol
= "Journal One"}`,
    },
  ]);

  assert.equal(result.identicalDuplicates, 1);
  assert.deepEqual(result.conflicts, []);
});

test("collapses whitespace-only duplicate citation definitions", () => {
  const first = `@article{same,
  title = {One},
  year = 2024
}`;
  const duplicate =
    "@article{same, title = {One}, year = 2024 }";

  const result = mergeBibliographies([
    { path: "first.bib", text: first },
    { path: "duplicate.bib", text: duplicate },
  ]);

  assert.equal(result.text.includes(first), true);
  assert.equal(result.text.includes(duplicate), false);
  assert.equal(result.entryCount, 1);
  assert.equal(result.identicalDuplicates, 1);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.warnings, []);
});

test("does not collapse semantic Unicode spacing when comparing entries", () => {
  const result = mergeBibliographies([
    { path: "space.bib", text: "@article{same, title={A B}}" },
    { path: "nbsp.bib", text: "@article{same, title={A\u00a0B}}" },
  ]);

  assert.equal(result.identicalDuplicates, 0);
  assert.equal(result.conflicts.length, 1);
  assert.match(result.text, /% CONFLICT from nbsp\.bib/);
  assert.equal(result.text.includes("A\u00a0B"), true);
});

test("keeps citation keys case-sensitive", () => {
  const result = mergeBibliographies([
    {
      path: "case.bib",
      text: `@article{Same, title={Upper}}
@article{same, title={Lower}}`,
    },
  ]);

  assert.equal(result.entryCount, 2);
  assert.equal(result.identicalDuplicates, 0);
  assert.deepEqual(result.conflicts, []);
});

test("keeps the first citation definition and line-comments later conflicts", () => {
  const result = mergeBibliographies([
    { path: "a.bib", text: "@article{same, title={One}}" },
    {
      path: "b.bib",
      text: `@article{same,
  title={Two}
}`,
    },
  ]);

  assert.match(result.text, /@article\{same, title=\{One\}\}/);
  assert.match(result.text, /% CONFLICT from b\.bib for citation key "same"/);
  assert.match(result.text, /% @article\{same,\n%   title=\{Two\}\n% \}/);
  assert.doesNotMatch(result.text, /\n@article\{same,\n  title=\{Two\}/);
  assert.equal(result.entryCount, 1);
  assert.equal(result.identicalDuplicates, 0);
  assert.deepEqual(result.conflicts, [
    {
      key: "same",
      kind: "citation",
      firstPath: "a.bib",
      conflictingPath: "b.bib",
    },
  ]);
  assert.deepEqual(result.warnings, [
    {
      code: "bibliography_conflict",
      message:
        'Conflicting citation key "same" from b.bib; keeping definition from a.bib.',
      path: "b.bib",
      key: "same",
      kind: "citation",
      firstPath: "a.bib",
    },
  ]);
});

test("deduplicates and preserves conflicts for parenthesized entries", () => {
  const result = mergeBibliographies([
    { path: "braced.bib", text: "@article{same, title={One}}" },
    { path: "identical.bib", text: "@ARTICLE(same, title={One})" },
    { path: "conflict.bib", text: "@article(same, title={Two})" },
  ]);

  assert.equal(result.entryCount, 1);
  assert.equal(result.identicalDuplicates, 1);
  assert.equal(result.conflicts.length, 1);
  assert.match(result.text, /% CONFLICT from conflict\.bib/);
  assert.match(result.text, /% @article\(same, title=\{Two\}\)/);
});

test("deduplicates and preserves conflicting string symbols without deduplicating preambles", () => {
  const result = mergeBibliographies([
    {
      path: "one.bib",
      text: `@string{journal = "Journal One"}
@preamble{"shared preamble"}`,
    },
    {
      path: "two.bib",
      text: `@string{journal = "Journal One" }
@preamble{"shared preamble"}`,
    },
    {
      path: "three.bib",
      text: '@string{journal = "Journal Two"}',
    },
  ]);

  assert.equal(result.entryCount, 0);
  assert.equal(result.identicalDuplicates, 1);
  assert.equal(result.text.match(/@preamble/g)?.length, 2);
  assert.match(result.text, /% CONFLICT from three\.bib for string key "journal"/);
  assert.deepEqual(result.conflicts, [
    {
      key: "journal",
      kind: "string",
      firstPath: "one.bib",
      conflictingPath: "three.bib",
    },
  ]);
  assert.equal(result.warnings.length, 1);
});

test("deduplicates string symbols case-insensitively", () => {
  const result = mergeBibliographies([
    { path: "upper.bib", text: '@string{Journal = "Journal One"}' },
    { path: "lower.bib", text: '@string{journal = "Journal One"}' },
  ]);

  assert.equal(result.identicalDuplicates, 1);
  assert.deepEqual(result.conflicts, []);
  assert.match(result.text, /@string\{Journal/);
  assert.doesNotMatch(result.text, /@string\{journal/);
});

test("detects case-variant string symbol conflicts", () => {
  const result = mergeBibliographies([
    { path: "upper.bib", text: '@string{Journal = "Journal One"}' },
    { path: "lower.bib", text: '@string{journal = "Journal Two"}' },
  ]);

  assert.equal(result.identicalDuplicates, 0);
  assert.deepEqual(result.conflicts, [
    {
      key: "journal",
      kind: "string",
      firstPath: "upper.bib",
      conflictingPath: "lower.bib",
    },
  ]);
  assert.match(result.text, /% CONFLICT from lower\.bib for string key "journal"/);
});

test("tracks string symbols separately from citation keys", () => {
  const result = mergeBibliographies([
    {
      path: "namespaces.bib",
      text: `@string{shared = "Month name"}
@misc{shared, title={Citation entry}}`,
    },
  ]);

  assert.equal(result.entryCount, 1);
  assert.equal(result.identicalDuplicates, 0);
  assert.deepEqual(result.conflicts, []);
  assert.match(result.text, /@string\{shared/);
  assert.match(result.text, /@misc\{shared/);
});
