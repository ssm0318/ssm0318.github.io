import assert from "node:assert/strict";
import test from "node:test";

import {
  BlobReader,
  BlobWriter,
  TextReader,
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

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const fixtureDate = new Date("2026-01-01T00:00:00.000Z");

const fixtures = [
  {
    name: "renamed root with nested table sources",
    wrapper: "orchard-report",
    configuredRoot: "submission-draft.tex",
    localRootReason: "detected",
    files: {
      "submission-draft.tex": String.raw`\documentclass{article}
\begin{document}
\input{sections/field-notes}
\bibliography{sources/reading-list}
\end{document}`,
      "sections/field-notes.tex": String.raw`The invented orchard trial is summarized below.
\input{tables/harvest-summary}`,
      "tables/harvest-summary.tex": String.raw`\begin{tabular}{lr}
Plot & Yield \\
North & 17 \\
\end{tabular}`,
      "tables/superseded-summary.tex": "THIS TABLE IS NOT ACTIVE",
      "sources/reading-list.bib": String.raw`@article{orchard-ridge-2026,
  author = {Avery, Rowan},
  title = {Synthetic Ridge Observations},
  year = {2026}
}`,
    },
    assertResult(result) {
      assert.equal(result.summary.root, "submission-draft.tex");
      assert.deepEqual(result.summary.sourceFiles, [
        "sections/field-notes.tex",
        "tables/harvest-summary.tex",
      ]);
      assert.match(result.mainTex, /invented orchard trial/u);
      assert.match(result.mainTex, /North & 17/u);
      assert.doesNotMatch(result.mainTex, /THIS TABLE IS NOT ACTIVE/u);
      assert.match(result.referencesBib, /orchard-ridge-2026/u);
      assert.equal(result.summary.bibliographyEntryCount, 1);
      assert.deepEqual([...result.attachments], []);
    },
  },
  {
    name: "nested active and icebox branches with image variants",
    wrapper: "signal-notebook",
    configuredRoot: "main.tex",
    localRootReason: "main.tex",
    files: {
      "main.tex": String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
\input{active/analysis}
\end{document}`,
      "active/analysis.tex": String.raw`Only this analysis branch is active.
\includegraphics{figures/signal}`,
      "active/figures/signal.pdf": encoder.encode("PDF-SIGNAL-BYTES"),
      "active/figures/signal.png": encoder.encode("PNG-SIGNAL-BYTES"),
      "icebox/draft.tex": String.raw`ARCHIVED DRAFT
\includegraphics{figures/discarded}`,
      "icebox/figures/discarded.pdf": encoder.encode("UNUSED-PDF-BYTES"),
    },
    assertResult(result) {
      assert.deepEqual(result.summary.sourceFiles, ["active/analysis.tex"]);
      assert.match(result.mainTex, /Only this analysis branch is active/u);
      assert.match(
        result.mainTex,
        /\\includegraphics\{attachments\/signal\.pdf\}/u,
      );
      assert.doesNotMatch(result.mainTex, /ARCHIVED DRAFT/u);
      assert.deepEqual([...result.attachments.keys()], [
        "attachments/signal.pdf",
      ]);
      assert.deepEqual(
        result.attachments.get("attachments/signal.pdf"),
        encoder.encode("PDF-SIGNAL-BYTES"),
      );
      assert.equal(result.summary.attachmentsIncluded, 1);
      assert.equal(
        result.warnings.some(({ code }) => code === "ambiguous_media"),
        true,
      );
    },
  },
  {
    name: "one root with six active bibliography files",
    wrapper: "six-shelf-study",
    configuredRoot: "main.tex",
    localRootReason: "main.tex",
    files: {
      "main.tex": String.raw`\documentclass{article}
\usepackage{biblatex}
\addbibresource{refs/01-canopy.bib}
\addbibresource{refs/02-stream.bib}
\addbibresource{refs/03-stone.bib}
\addbibresource{refs/04-wind.bib}
\addbibresource{refs/05-moss.bib}
\addbibresource{refs/06-light.bib}
\begin{document}
Six invented sources are cited together.
\end{document}`,
      "refs/01-canopy.bib":
        "@article{canopy-note, title={Canopy Note}, year={2021}}",
      "refs/02-stream.bib":
        "@article{stream-note, title={Stream Note}, year={2022}}",
      "refs/03-stone.bib":
        "@article{stone-note, title={Stone Note}, year={2023}}",
      "refs/04-wind.bib":
        "@article{wind-note, title={Wind Note}, year={2024}}",
      "refs/05-moss.bib":
        "@article{moss-note, title={Moss Note}, year={2025}}",
      "refs/06-light.bib":
        "@article{light-note, title={Light Note}, year={2026}}",
    },
    assertResult(result) {
      assert.equal(result.summary.bibliographyFiles.length, 6);
      assert.equal(result.summary.bibliographyEntryCount, 6);
      assert.equal(result.summary.bibliographyInferred, false);
      assert.equal(
        [...result.mainTex.matchAll(/\\addbibresource\{references\.bib\}/gu)]
          .length,
        1,
      );
      for (const key of [
        "canopy-note",
        "stream-note",
        "stone-note",
        "wind-note",
        "moss-note",
        "light-note",
      ]) {
        assert.match(result.referencesBib, new RegExp(`\\b${key}\\b`, "u"));
      }
      assert.deepEqual([...result.attachments], []);
    },
  },
];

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

function logicalAttachments(attachments) {
  return [...attachments].map(([path, bytes]) => [path, [...bytes]]);
}

function logicalResult(result) {
  return {
    mainTex: result.mainTex,
    referencesBib: result.referencesBib,
    attachments: logicalAttachments(result.attachments),
    summary: result.summary,
    warnings: result.warnings,
  };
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
          await entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false }),
        );
      }
    }
    return {
      entries: entries.map(({ directory, filename }) => ({ directory, filename })),
      files,
    };
  } finally {
    await reader.close();
  }
}

function assertExactOutputContract(result, output) {
  assert.deepEqual(output.entries.slice(0, 3), [
    { directory: false, filename: "main.tex" },
    { directory: false, filename: "references.bib" },
    { directory: true, filename: "attachments/" },
  ]);
  assert.equal(output.entries.length, result.attachments.size + 3);
  assert.equal(decoder.decode(output.files.get("main.tex")), result.mainTex);
  assert.equal(
    decoder.decode(output.files.get("references.bib")),
    result.referencesBib,
  );

  const outputAttachments = output.entries.slice(3);
  assert.deepEqual(
    outputAttachments.map(({ filename }) => filename),
    [...result.attachments.keys()].sort((left, right) =>
      left.localeCompare(right),
    ),
  );
  for (const { directory, filename } of outputAttachments) {
    assert.equal(directory, false);
    assert.match(filename, /^attachments\/[^/]+$/u);
    assert.doesNotMatch(filename, /\.(?:tex|ltx|bib)$/iu);
    assert.deepEqual(output.files.get(filename), result.attachments.get(filename));
  }
}

async function runBrowserPipeline(input, configuredRoot) {
  const archive = await readProjectArchive(input);
  const root = await detectRootDocument(archive, configuredRoot);
  assert.equal(root.status, "selected");
  const result = await consolidateProject({
    archive,
    root: root.root,
    omitMedia: false,
  });
  const outputBlob = await writeOutputArchive(result);
  const output = await inspectOutputArchive(outputBlob);
  assertExactOutputContract(result, output);
  return { archive, root, result, output };
}

for (const fixture of fixtures) {
  test(`${fixture.name} is logically identical for upload and relay inputs`, async () => {
    const sourceBlob = await makeProjectZip(fixture);
    const relayBuffer = await sourceBlob.arrayBuffer();
    const relayBytes = new Uint8Array(relayBuffer.slice(0));

    const local = await runBrowserPipeline(sourceBlob);
    const fromRelayBuffer = await runBrowserPipeline(
      relayBuffer,
      fixture.configuredRoot,
    );
    const fromRelayBytes = await runBrowserPipeline(
      relayBytes,
      fixture.configuredRoot,
    );

    assert.equal(local.archive.projectRoot, fixture.wrapper);
    assert.equal(fromRelayBuffer.archive.projectRoot, fixture.wrapper);
    assert.equal(local.root.reason, fixture.localRootReason);
    assert.equal(fromRelayBuffer.root.reason, "configured");
    assert.equal(fromRelayBytes.root.reason, "configured");
    assert.deepEqual(
      logicalResult(local.result),
      logicalResult(fromRelayBuffer.result),
    );
    assert.deepEqual(
      logicalResult(local.result),
      logicalResult(fromRelayBytes.result),
    );
    assert.deepEqual(
      [...local.output.files].map(([path, bytes]) => [path, [...bytes]]),
      [...fromRelayBuffer.output.files].map(([path, bytes]) => [
        path,
        [...bytes],
      ]),
    );

    fixture.assertResult(local.result);
  });
}
