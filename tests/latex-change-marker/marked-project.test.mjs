import assert from "node:assert/strict";
import test from "node:test";

import {
  BlobReader,
  TextWriter,
  ZipReader,
} from "@zip.js/zip.js";

import { writeOutputArchive } from "../../src/lib/latex-flattener/archive.mjs";
import { createMarkedProject } from "../../src/lib/latex-change-marker/marked-project.mjs";

test("marked projects preserve revised bibliography and attachment identity", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}Revised text.\end{document}`;
  const start = mainTex.indexOf("Revised");
  const attachments = new Map([
    ["attachments/figure.pdf", new Uint8Array([1, 2, 3])],
  ]);
  const revised = {
    mainTex,
    referencesBib: "@article{revised, title={Revised}}\n",
    attachments,
    summary: { root: "paper.tex", sourceFileCount: 4 },
    warnings: [{ code: "existing_warning", message: "Existing warning." }],
  };
  const review = {
    changes: [
      {
        id: "change-0001",
        autoCategory: "minor",
        category: "minor",
        phraseRange: { start, end: start + "Revised".length },
        sentenceRange: { start, end: start + "Revised text.".length },
      },
    ],
  };
  const result = createMarkedProject({
    revised,
    review,
    overrides: new Map(),
    colorMode: "two",
  });

  assert.equal(result.referencesBib, revised.referencesBib);
  assert.strictEqual(result.attachments, attachments);
  assert.match(result.mainTex, /\\ChangeMarkerMinor\{Revised\}/u);
  assert.deepEqual(result.summary, {
    root: "paper.tex",
    sourceFileCount: 4,
    changeMarker: {
      colorMode: "two",
      ignored: 0,
      macroNames: {
        minor: "ChangeMarkerMinor",
        substantial: "ChangeMarkerSubstantial",
      },
      marked: 1,
      minor: 1,
      substantial: 0,
      unsafeUnmarked: 0,
    },
  });
  assert.deepEqual(result.warnings, revised.warnings);
});

test("marked projects append unsafe warnings without mutating revised warnings", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}\verb|unsafe|\end{document}`;
  const start = mainTex.indexOf("unsafe");
  const existing = Object.freeze([
    Object.freeze({ code: "existing_warning", message: "Existing warning." }),
  ]);
  const result = createMarkedProject({
    revised: {
      mainTex,
      referencesBib: "",
      attachments: new Map(),
      summary: {},
      warnings: existing,
    },
    review: {
      changes: [
        {
          id: "change-0001",
          autoCategory: "minor",
          category: "minor",
          phraseRange: { start, end: start + 6 },
          sentenceRange: { start, end: start + 6 },
        },
      ],
    },
    overrides: new Map(),
    colorMode: "two",
  });

  assert.equal(existing.length, 1);
  assert.equal(result.warnings.length, 2);
  assert.equal(result.warnings[1].code, "unsafe_change_range");
  assert.equal(result.summary.changeMarker.unsafeUnmarked, 1);
});

test("marked projects retain the exact downloadable ZIP contract", async () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}Revised.\end{document}`;
  const start = mainTex.indexOf("Revised");
  const marked = createMarkedProject({
    revised: {
      mainTex,
      referencesBib: "@misc{revised}\n",
      attachments: new Map([
        ["attachments/note.txt", new TextEncoder().encode("attachment")],
      ]),
      summary: {},
      warnings: [],
    },
    review: {
      changes: [
        {
          id: "change-0001",
          autoCategory: "minor",
          category: "minor",
          phraseRange: { start, end: start + 7 },
          sentenceRange: { start, end: start + 8 },
        },
      ],
    },
    overrides: new Map(),
    colorMode: "two",
  });
  const blob = await writeOutputArchive(marked);
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  const entries = await reader.getEntries();
  assert.deepEqual(entries.map(({ filename }) => filename), [
    "main.tex",
    "references.bib",
    "attachments/",
    "attachments/note.txt",
  ]);
  const mainEntry = entries.find(({ filename }) => filename === "main.tex");
  assert.match(await mainEntry.getData(new TextWriter()), /\\ChangeMarkerMinor/u);
  await reader.close();
});
