import assert from "node:assert/strict";
import test from "node:test";

import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js";

import {
  readProjectArchive,
  writeOutputArchive,
} from "../../src/lib/latex-flattener/archive.mjs";
import { consolidateProject } from "../../src/lib/latex-flattener/consolidator.mjs";
import { detectRootDocument } from "../../src/lib/latex-flattener/root-detector.mjs";
import { compareLatexDocuments } from "../../src/lib/latex-change-marker/compare.mjs";
import { createChangeMarkerController } from "../../src/lib/latex-change-marker/controller.mjs";
import { createMarkedProject } from "../../src/lib/latex-change-marker/marked-project.mjs";

const encoder = new TextEncoder();
const fixtureDate = new Date("2026-01-01T00:00:00.000Z");
const revisedAttachment = encoder.encode("INVENTED-REVISED-FIGURE-BYTES");
const revisedBibliography = `${String.raw`@article{revised-evidence,
  author = {Example, Riley},
  title = {Revised Synthetic Evidence},
  year = {2026}
}`}\n`;

function projectFixtures({ deletionOnly = false } = {}) {
  const originalSentences =
    "The calibrated model is robust. A measured value was 4. Original-only sentence disappears.";
  const revisedSentences = deletionOnly
    ? "The calibrated model is robust. A measured value was 4."
    : "The calibrated model is highly robust. A measured value was 5.";

  return {
    original: {
      wrapper: "invented-original-project",
      configuredRoot: "manuscript.tex",
      files: {
        "manuscript.tex": String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
\input{draft/body}
\bibliography{draft/original-library}
\end{document}`,
        "draft/body.tex": String.raw`\section{Findings}
${originalSentences}
\includegraphics{old/original-figure}`,
        "draft/original-library.bib": String.raw`@article{original-evidence,
  title = {Original Synthetic Evidence},
  year = {2025}
}`,
        "draft/old/original-figure.pdf": encoder.encode(
          "INVENTED-ORIGINAL-FIGURE-BYTES",
        ),
      },
    },
    revised: {
      wrapper: "invented-revised-project",
      configuredRoot: "main.tex",
      files: {
        "main.tex": String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
\input{content/results}
\bibliography{sources/revised-library}
\end{document}`,
        "content/results.tex": String.raw`\section{Findings}
${revisedSentences}
\includegraphics{../assets/revised-figure}`,
        "sources/revised-library.bib": revisedBibliography,
        "assets/revised-figure.pdf": revisedAttachment,
      },
    },
  };
}

async function makeProjectZip(fixture) {
  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    level: 0,
    useWebWorkers: false,
  });
  for (const [path, contents] of Object.entries(fixture.files)) {
    const reader =
      typeof contents === "string"
        ? new TextReader(contents)
        : new Uint8ArrayReader(contents);
    await writer.add(`${fixture.wrapper}/${path}`, reader, {
      lastModDate: fixtureDate,
    });
  }
  return writer.close();
}

async function inputShape(blob, type) {
  if (type === "link") return blob;
  return blob.slice(0, blob.size, "application/zip");
}

async function consolidateInput(blob, fixture, type, omitMedia = false) {
  const archive = await readProjectArchive(await inputShape(blob, type));
  const root = await detectRootDocument(
    archive,
    type === "link" ? fixture.configuredRoot : "",
  );
  assert.equal(root.status, "selected");
  return consolidateProject({ archive, root: root.root, omitMedia });
}

async function inspectOutputArchive(blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    const files = new Map();
    for (const entry of entries) {
      if (!entry.directory) {
        files.set(
          entry.filename,
          await entry.getData(new Uint8ArrayWriter(), {
            useWebWorkers: false,
          }),
        );
      }
    }
    const mainEntry = entries.find(({ filename }) => filename === "main.tex");
    const bibliographyEntry = entries.find(
      ({ filename }) => filename === "references.bib",
    );
    return {
      entries: entries.map(({ filename }) => filename),
      files,
      mainTex: await mainEntry.getData(new TextWriter()),
      referencesBib: await bibliographyEntry.getData(new TextWriter()),
    };
  } finally {
    await reader.close();
  }
}

function logicalOutput(output) {
  return {
    entries: output.entries,
    files: [...output.files].map(([path, bytes]) => [path, [...bytes]]),
  };
}

function assertRevisedOutput(output) {
  assert.deepEqual(output.entries, [
    "main.tex",
    "references.bib",
    "attachments/",
    "attachments/revised-figure.pdf",
  ]);
  assert.equal(output.referencesBib, revisedBibliography);
  assert.deepEqual(
    output.files.get("attachments/revised-figure.pdf"),
    revisedAttachment,
  );
  assert.equal(output.files.has("attachments/original-figure.pdf"), false);
}

async function preparePair(
  { original, revised },
  originalType,
  revisedType,
  { omitMedia = false } = {},
) {
  const [originalBlob, revisedBlob] = await Promise.all([
    makeProjectZip(original),
    makeProjectZip(revised),
  ]);
  const [originalProject, revisedProject] = await Promise.all([
    consolidateInput(originalBlob, original, originalType, omitMedia),
    consolidateInput(revisedBlob, revised, revisedType, omitMedia),
  ]);
  const review = compareLatexDocuments(
    originalProject.mainTex,
    revisedProject.mainTex,
  );
  return { originalProject, revisedProject, review };
}

async function markedOutput(prepared, options = {}) {
  const marked = createMarkedProject({
    revised: prepared.revisedProject,
    review: prepared.review,
    overrides: options.overrides ?? new Map(),
    colorMode: options.colorMode ?? "two",
  });
  const archive = await writeOutputArchive(marked);
  return { marked, output: await inspectOutputArchive(archive) };
}

test("cross-input link/link, link/ZIP, ZIP/link, and ZIP/ZIP pairs produce equivalent marked ZIPs", async () => {
  const combinations = [
    ["link", "link"],
    ["link", "zip"],
    ["zip", "link"],
    ["zip", "zip"],
  ];
  const snapshots = [];

  for (const [originalType, revisedType] of combinations) {
    const prepared = await preparePair(
      projectFixtures(),
      originalType,
      revisedType,
    );
    assert.equal(
      prepared.review.changes.some(({ autoCategory }) => autoCategory === "minor"),
      true,
      `${originalType}/${revisedType} minor change`,
    );
    assert.equal(
      prepared.review.changes.some(
        ({ autoCategory }) => autoCategory === "substantial",
      ),
      true,
      `${originalType}/${revisedType} substantial change`,
    );

    const { output } = await markedOutput(prepared);
    assertRevisedOutput(output);
    assert.match(output.mainTex, /\\ChangeMarkerMinor\{/u);
    assert.match(output.mainTex, /\\ChangeMarkerSubstantial\{/u);
    assert.doesNotMatch(
      output.mainTex,
      /Original-only sentence|DIFdel|sout/u,
    );
    snapshots.push(logicalOutput(output));
  }

  for (const snapshot of snapshots.slice(1)) {
    assert.deepEqual(snapshot, snapshots[0]);
  }
});

test("default worker controller pipeline turns relay-shaped Blob sources into a marked ZIP", async () => {
  const fixtures = projectFixtures();
  const [originalBlob, revisedBlob] = await Promise.all([
    makeProjectZip(fixtures.original),
    makeProjectZip(fixtures.revised),
  ]);
  const messages = [];
  const controller = createChangeMarkerController({
    postMessage(message) {
      messages.push(message);
    },
  });

  await controller.handleMessage({
    type: "start",
    original: {
      source: originalBlob,
      configuredRoot: fixtures.original.configuredRoot,
      name: "original-link.zip",
    },
    revised: {
      source: revisedBlob,
      configuredRoot: "",
      name: "revised-upload.zip",
    },
  });

  const ready = messages.at(-1);
  assert.equal(ready.type, "review-ready");
  assert.equal(ready.original.root, "manuscript.tex");
  assert.equal(ready.revised.root, "main.tex");
  assert.equal(ready.changes.length > 0, true);

  await controller.handleMessage({
    type: "generate",
    overrides: new Map(),
    colorMode: "two",
  });

  const complete = messages.at(-1);
  assert.equal(complete.type, "complete");
  assert.equal(complete.filename, "revised-upload-marked.zip");
  const output = await inspectOutputArchive(complete.archive);
  assertRevisedOutput(output);
  assert.match(output.mainTex, /\\ChangeMarkerMinor\{/u);
  assert.match(output.mainTex, /\\ChangeMarkerSubstantial\{/u);
});

test("marked ZIP generation honors manual ignore and one- and two-color modes", async () => {
  const prepared = await preparePair(projectFixtures(), "zip", "zip");
  const minor = prepared.review.changes.find(
    ({ autoCategory }) => autoCategory === "minor",
  );
  assert.ok(minor);

  const twoColor = await markedOutput(prepared, { colorMode: "two" });
  assert.match(twoColor.output.mainTex, /0057B8/u);
  assert.match(twoColor.output.mainTex, /8A1C7C/u);
  assert.match(
    twoColor.output.mainTex,
    /\\def\\ChangeMarkerHighlightsEnabled\{\} % Comment out this line for clean text\./u,
  );
  assert.match(
    twoColor.output.mainTex,
    /\\ifcsname ChangeMarkerHighlightsEnabled\\endcsname[\s\S]*0057B8[\s\S]*\\else[\s\S]*\\long\\def\\ChangeMarkerMinor#1\{#1\}[\s\S]*\\fi/u,
  );
  assert.match(twoColor.output.mainTex, /\\ChangeMarkerMinor\{/u);
  assert.match(twoColor.output.mainTex, /\\ChangeMarkerSubstantial\{/u);
  assertRevisedOutput(twoColor.output);

  const oneColor = await markedOutput(prepared, {
    colorMode: "one",
    overrides: new Map([[minor.id, "ignore"]]),
  });
  assert.equal(oneColor.marked.summary.changeMarker.colorMode, "one");
  assert.equal(oneColor.marked.summary.changeMarker.ignored, 1);
  assert.equal(oneColor.marked.summary.changeMarker.minor, 0);
  assert.equal(
    [...oneColor.output.mainTex.matchAll(/0057B8/gu)].length,
    2,
  );
  assert.doesNotMatch(oneColor.output.mainTex, /8A1C7C/u);
  assert.doesNotMatch(oneColor.output.mainTex, /\\ChangeMarkerMinor\{/u);
  assert.match(oneColor.output.mainTex, /model is highly robust/u);
  assertRevisedOutput(oneColor.output);
});

test("cross-input deletion-only revisions create no review record or marked ZIP deletion syntax", async () => {
  const prepared = await preparePair(
    projectFixtures({ deletionOnly: true }),
    "link",
    "zip",
  );
  assert.deepEqual(prepared.review.changes, []);
  assert.equal(prepared.review.stats.total, 0);

  const { marked, output } = await markedOutput(prepared);
  assert.equal(marked.summary.changeMarker.marked, 0);
  assertRevisedOutput(output);
  assert.doesNotMatch(
    output.mainTex,
    /ChangeMarker|Original-only sentence|DIFdel|sout/u,
  );
});

test("omit mode does not compare generated placeholder attachment paths", async () => {
  const prepared = await preparePair(
    projectFixtures({ deletionOnly: true }),
    "zip",
    "zip",
    { omitMedia: true },
  );

  assert.deepEqual(prepared.review.changes, []);
  assert.match(
    prepared.originalProject.mainTex,
    /\\FlatTeXOmittedAttachment\{draft\/old\/original-figure\.pdf\}/u,
  );
  assert.match(
    prepared.revisedProject.mainTex,
    /\\FlatTeXOmittedAttachment\{assets\/revised-figure\.pdf\}/u,
  );
  assert.deepEqual([...prepared.revisedProject.attachments], []);
});
