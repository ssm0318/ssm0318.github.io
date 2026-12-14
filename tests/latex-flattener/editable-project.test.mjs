import assert from "node:assert/strict";
import test from "node:test";

import {
  BlobWriter,
  TextReader,
  Uint8ArrayReader,
  ZipWriter,
} from "@zip.js/zip.js";

import { readProjectArchive } from "../../src/lib/latex-flattener/archive.mjs";
import { packageEditableProject } from "../../src/lib/latex-flattener/editable-project.mjs";

const encoder = new TextEncoder();

async function projectArchive(files) {
  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    level: 0,
    useWebWorkers: false,
  });
  for (const [path, contents] of Object.entries(files)) {
    await writer.add(
      `source-project/${path}`,
      typeof contents === "string"
        ? new TextReader(contents)
        : new Uint8ArrayReader(contents),
    );
  }
  return readProjectArchive(await writer.close());
}

test("packages every safe source file under its original logical path", async () => {
  const archive = await projectArchive({
    "main.tex": String.raw`\documentclass{article}\input{sections/methods}`,
    "sections/methods.tex": "Methods remain editable.",
    "appendix.tex": "This independent document remains available.",
    "references/local.bib": "@article{local, title={Local}}",
    "styles/paper.sty": "\\ProvidesPackage{paper}",
    "figures/result.pdf": encoder.encode([0x25, 0x50, 0x44, 0x46]),
  });
  const progress = [];

  const result = await packageEditableProject({
    archive,
    root: "main.tex",
    onProgress(event) {
      progress.push(event);
    },
  });

  assert.deepEqual([...result.files.keys()], [
    "appendix.tex",
    "figures/result.pdf",
    "main.tex",
    "references/local.bib",
    "sections/methods.tex",
    "styles/paper.sty",
  ]);
  assert.equal(
    new TextDecoder().decode(result.files.get("sections/methods.tex")),
    "Methods remain editable.",
  );
  assert.deepEqual(result.files.get("figures/result.pdf"), encoder.encode([0x25, 0x50, 0x44, 0x46]));
  assert.deepEqual(result.summary.sourceFiles, [
    "appendix.tex",
    "main.tex",
    "sections/methods.tex",
  ]);
  assert.deepEqual(result.summary.bibliographyFiles, ["references/local.bib"]);
  assert.deepEqual(result.summary.attachmentFiles, [
    "figures/result.pdf",
    "styles/paper.sty",
  ]);
  assert.equal(result.summary.root, "main.tex");
  assert.equal(progress.some(({ stage }) => stage === "collection"), true);
});

test("omit-media preserves nested source, styles, and table data", async () => {
  const archive = await projectArchive({
    "main.tex": "Document",
    "chapters/intro.ltx": "Introduction",
    "references/local.bib": "@article{local,}",
    "figure.png": encoder.encode("PNG"),
    "inserts/series.csv": "group,total\nTest,17",
    "inserts/plot.pdf": "a figure",
    "paper.sty": "style",
  });

  const result = await packageEditableProject({
    archive,
    root: "main.tex",
    omitMedia: true,
  });

  assert.deepEqual([...result.files.keys()], [
    "chapters/intro.ltx",
    "inserts/series.csv",
    "main.tex",
    "paper.sty",
    "references/local.bib",
  ]);
  assert.equal(result.summary.attachmentsOmitted, 2);
  assert.deepEqual(result.warnings.at(0).paths, ["figure.png", "inserts/plot.pdf"]);
});

