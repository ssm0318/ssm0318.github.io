import assert from "node:assert/strict";
import test from "node:test";

import { LIMITS } from "../../src/lib/latex-flattener/constants.mjs";
import { detectRootDocument } from "../../src/lib/latex-flattener/root-detector.mjs";

function makeArchive(files) {
  const source = new Map(Object.entries(files));
  return {
    entries: new Map([...source.keys()].map((path) => [path, { path }])),
    async readText(path) {
      return source.get(path);
    },
  };
}

const document = (body = "") => String.raw`\documentclass{article}
\begin{document}
${body}
\end{document}`;

test("selects an existing configured root before main.tex", async () => {
  const archive = makeArchive({
    "0_main.tex": document("renamed"),
    "main.tex": document("conventional"),
  });

  assert.deepEqual(await detectRootDocument(archive, "0_main.tex"), {
    status: "selected",
    root: "0_main.tex",
    reason: "configured",
    candidates: [],
  });
});

test("falls back to the exact top-level main.tex when a configured root is missing", async () => {
  const archive = makeArchive({
    "main.tex": "plain source without a document wrapper",
    "draft/main.tex": document("draft"),
  });

  assert.deepEqual(await detectRootDocument(archive, "missing.tex"), {
    status: "selected",
    root: "main.tex",
    reason: "main.tex",
    candidates: [],
  });
});

test("detects a renamed root from active document markers", async () => {
  const archive = makeArchive({
    "0_main.tex": document("renamed"),
    "notes.tex": String.raw`% \documentclass{book}
\begin{verbatim}\begin{document}\end{verbatim}`,
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "selected",
    root: "0_main.tex",
    reason: "detected",
    candidates: [],
  });
});

test("suppresses a candidate referenced by another candidate", async () => {
  const archive = makeArchive({
    "paper.tex": document(String.raw`\input{draft/appendix}`),
    "draft/appendix.tex": document("appendix"),
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "selected",
    root: "paper.tex",
    reason: "detected",
    candidates: [],
  });
});

test("suppresses a candidate referenced through an import directory", async () => {
  const archive = makeArchive({
    "roots/paper.tex": document(String.raw`\import{draft}{appendix}`),
    "draft/appendix.tex": document("appendix"),
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "selected",
    root: "roots/paper.tex",
    reason: "detected",
    candidates: [],
  });
});

test("does not treat includeonly declarations as root inclusion edges", async () => {
  const archive = makeArchive({
    "a.tex": document("alpha"),
    "b.tex": document(String.raw`\includeonly{a}`),
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "choice",
    root: null,
    reason: "ambiguous",
    candidates: ["a.tex", "b.tex"],
  });
});

test("does not suppress a root candidate from a nested token in an unterminated group", async () => {
  const archive = makeArchive({
    "alpha.tex": document(String.raw`\input{outer \input{beta}`),
    "beta.tex": document("beta"),
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "choice",
    root: null,
    reason: "ambiguous",
    candidates: ["alpha.tex", "beta.tex"],
  });
});

test("does not suppress a root from a consumed argument when a later group is missing", async () => {
  const archive = makeArchive({
    "alpha.tex": document(String.raw`\import{\input{beta}}`),
    "beta.tex": document("beta"),
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "choice",
    root: null,
    reason: "ambiguous",
    candidates: ["alpha.tex", "beta.tex"],
  });
});

test("resolves a source reference after removing a comment from its argument", async () => {
  const archive = makeArchive({
    "alpha.tex": document(String.raw`\input{beta% note
}`),
    "beta.tex": document("beta"),
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "selected",
    root: "alpha.tex",
    reason: "detected",
    candidates: [],
  });
});

test("prefers the shallowest unreferenced candidate", async () => {
  const archive = makeArchive({
    "draft/paper.tex": document("draft"),
    "archive/old/paper.tex": document("old"),
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "selected",
    root: "draft/paper.tex",
    reason: "detected",
    candidates: [],
  });
});

test("returns a deterministic choice when multiple roots remain tied", async () => {
  const archive = makeArchive({
    "beta.ltx": document("beta"),
    "alpha.tex": document("alpha"),
    "readme.txt": "not LaTeX",
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "choice",
    root: null,
    reason: "ambiguous",
    candidates: ["alpha.tex", "beta.ltx"],
  });
});

test("returns a root-document error result when no active candidate exists", async () => {
  const archive = makeArchive({
    "chapter.tex": String.raw`\section{Only a chapter}`,
    "commented.ltx": String.raw`% \documentclass{article}
% \begin{document}`,
  });

  assert.deepEqual(await detectRootDocument(archive), {
    status: "error",
    root: null,
    reason: "not-found",
    candidates: [],
  });
});

test("rejects an oversized renamed-root candidate before dependency scanning", async () => {
  const archive = makeArchive({
    "renamed-root.tex": "X".repeat(LIMITS.sourceTextCodeUnits + 1),
  });

  await assert.rejects(detectRootDocument(archive), (error) => {
    assert.equal(error.code, "source_text_size");
    assert.match(error.message, /renamed-root\.tex/u);
    return true;
  });
});

test("rejects an impossible-size renamed-root candidate before reading it", async () => {
  const reads = [];
  const path = "renamed-root.tex";
  const archive = {
    entries: new Map([
      [
        path,
        {
          path,
          uncompressedSize: LIMITS.sourceTextCodeUnits * 3 + 4,
        },
      ],
    ]),
    async readText(readPath) {
      reads.push(readPath);
      throw new Error(`unexpected archive text read: ${readPath}`);
    },
  };

  await assert.rejects(detectRootDocument(archive), (error) => {
    assert.equal(error.code, "source_text_size");
    assert.match(error.message, /renamed-root\.tex/u);
    return true;
  });
  assert.deepEqual(reads, []);
});
