import assert from "node:assert/strict";
import test from "node:test";

import { LIMITS } from "../../src/lib/latex-flattener/constants.mjs";
import { consolidateProject } from "../../src/lib/latex-flattener/consolidator.mjs";
import { detectRootDocument } from "../../src/lib/latex-flattener/root-detector.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function makeArchive(files) {
  const pairs = Array.isArray(files) ? files : Object.entries(files);
  const source = new Map(
    pairs.map(([path, value]) => [
      path,
      value instanceof Uint8Array ? value.slice() : encoder.encode(value),
    ]),
  );

  return {
    entries: new Map(
      [...source].map(([path, bytes]) => [
        path,
        { path, compressedSize: bytes.byteLength, uncompressedSize: bytes.byteLength },
      ]),
    ),
    projectRoot: "",
    async readBytes(path) {
      const bytes = source.get(path);
      if (!bytes) throw new Error(`missing synthetic entry: ${path}`);
      return bytes.slice();
    },
    async readText(path) {
      const bytes = source.get(path);
      if (!bytes) throw new Error(`missing synthetic entry: ${path}`);
      return decoder.decode(bytes);
    },
  };
}

function count(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function warningCodes(result) {
  return result.warnings.map(({ code }) => code);
}

function assertNoSourceAttachments(result) {
  assert.deepEqual(
    [...result.attachments.keys()].filter((name) => /\.(?:tex|ltx|bib)$/iu.test(name)),
    [],
  );
}

test("recursively inlines root-first and current-directory inputs while honoring includeonly, repeats, and cycles", async () => {
  const progress = [];
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\includeonly{chapters/keep}
\begin{document}
\input{sections/intro}
\include{chapters/keep}
\include{chapters/drop}
\input{repeat}
\input{repeat}
\input{preferred}
\input{cycle/a}
\input{missing}
\input{\dynamicname}
\end{document}`,
    "shared.tex": "ROOT-FIRST SHARED",
    "sections/shared.tex": "WRONG CURRENT-DIRECTORY SHARED",
    "sections/intro.tex": String.raw`INTRO
\input{shared}
\input{local}`,
    "sections/local.tex": "CURRENT-DIRECTORY FALLBACK",
    "chapters/keep.tex": "INCLUDED CHAPTER",
    "chapters/drop.tex": "EXCLUDED CHAPTER",
    "repeat.tex": "REPEATED BODY",
    "preferred.tex": "PREFERRED TEX SOURCE",
    "preferred.ltx": "UNPREFERRED LTX SOURCE",
    "cycle/a.tex": String.raw`CYCLE A
\input{cycle/b}`,
    "cycle/b.tex": String.raw`CYCLE B
\input{cycle/a}`,
    "unused/draft.tex": "UNREACHABLE DRAFT",
  });

  const result = await consolidateProject({
    archive,
    root: "main.tex",
    onProgress(event) {
      progress.push(event);
    },
  });

  assert.match(result.mainTex, /BEGIN inlined: sections\/intro\.tex/u);
  assert.match(result.mainTex, /ROOT-FIRST SHARED/u);
  assert.doesNotMatch(result.mainTex, /WRONG CURRENT-DIRECTORY SHARED/u);
  assert.match(result.mainTex, /CURRENT-DIRECTORY FALLBACK/u);
  assert.match(result.mainTex, /INCLUDED CHAPTER/u);
  assert.doesNotMatch(result.mainTex, /EXCLUDED CHAPTER/u);
  assert.match(result.mainTex, /excluded by \\includeonly/u);
  assert.equal(count(result.mainTex, /REPEATED BODY/gu), 2);
  assert.match(result.mainTex, /PREFERRED TEX SOURCE/u);
  assert.doesNotMatch(result.mainTex, /UNPREFERRED LTX SOURCE/u);
  assert.equal(warningCodes(result).includes("ambiguous_source"), true);
  assert.equal(count(result.mainTex, /CYCLE A/gu), 1);
  assert.equal(count(result.mainTex, /CYCLE B/gu), 1);
  assert.match(result.mainTex, /circular inclusion omitted[^\n]*\\input\{cycle\/a\}/u);
  assert.match(result.mainTex, /\\input\{missing\}/u);
  assert.match(result.mainTex, /\\input\{\\dynamicname\}/u);
  assert.doesNotMatch(result.mainTex, /UNREACHABLE DRAFT/u);

  assert.equal(result.summary.root, "main.tex");
  assert.equal(result.summary.sourceFiles.includes("sections/intro.tex"), true);
  assert.equal(result.summary.sourceFiles.includes("repeat.tex"), true);
  assert.equal(result.summary.sourceOccurrences > result.summary.sourceFiles.length, true);
  assert.equal(result.summary.unresolvedReferences, 2);
  assert.equal(warningCodes(result).includes("circular_inclusion"), true);
  assert.equal(warningCodes(result).filter((code) => code === "unresolved_source").length, 2);
  assert.equal(progress[0].stage, "consolidation");
  assert.equal(progress[0].phase, "start");
  assert.equal(progress.some(({ phase, path }) => phase === "source" && path === "repeat.tex"), true);
  assert.equal(progress.at(-1).phase, "complete");
  assertNoSourceAttachments(result);
});

test("does not leak a nested root document directory into ordinary child input resolution", async () => {
  const archive = makeArchive({
    "roots/main.tex": String.raw`\documentclass{article}
\begin{document}\input{sections/intro}\end{document}`,
    "roots/sections/intro.tex": String.raw`INTRO \input{shared}`,
    "roots/shared.tex": "WRONG ROOT-DOCUMENT DIRECTORY",
    "roots/sections/shared.tex": "RIGHT INCLUDING-FILE DIRECTORY",
  });

  const result = await consolidateProject({ archive, root: "roots/main.tex" });

  assert.match(result.mainTex, /RIGHT INCLUDING-FILE DIRECTORY/u);
  assert.doesNotMatch(result.mainTex, /WRONG ROOT-DOCUMENT DIRECTORY/u);
});

test("fails fatally when recursive source inclusion reaches the published depth limit", async () => {
  const files = {
    "main.tex": String.raw`\documentclass{article}
\begin{document}\input{levels/0}\end{document}`,
  };
  for (let index = 0; index <= LIMITS.inclusionDepth; index += 1) {
    files[`levels/${index}.tex`] =
      index === LIMITS.inclusionDepth
        ? "TOO DEEP"
        : String.raw`LEVEL ${index} \input{levels/${index + 1}}`;
  }

  await assert.rejects(
    consolidateProject({ archive: makeArchive(files), root: "main.tex" }),
    (error) => {
      assert.equal(error.code, "inclusion_depth");
      assert.match(error.message, /levels\/99\.tex|levels\/100\.tex/u);
      return true;
    },
  );
});

test("preserves repeated source inclusion through the published occurrence boundary", async () => {
  const publishedOccurrenceLimit = 10_000;
  const archive = makeArchive({
    "main.tex": `${String.raw`\input{repeat}`.repeat(publishedOccurrenceLimit)}`,
    "repeat.tex": "R",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.equal(LIMITS.inclusionOccurrences, publishedOccurrenceLimit);
  assert.equal(result.summary.sourceOccurrences, publishedOccurrenceLimit);
  assert.equal(count(result.mainTex, /BEGIN inlined: repeat\.tex/gu), publishedOccurrenceLimit);
});

test("stops exponential repeated source expansion at the occurrence limit", async () => {
  const files = { "main.tex": String.raw`\input{level-0}` };
  for (let level = 0; level <= 13; level += 1) {
    files[`level-${level}.tex`] =
      level === 13
        ? "LEAF"
        : String.raw`\input{level-${level + 1}}\input{level-${level + 1}}`;
  }

  await assert.rejects(
    consolidateProject({ archive: makeArchive(files), root: "main.tex" }),
    (error) => {
      assert.equal(error.code, "inclusion_occurrences");
      assert.match(error.message, /level-/u);
      return true;
    },
  );
});

test("stops expanded source text before it exceeds the published code-unit limit", async () => {
  const publishedCodeUnitLimit = 16 * 1024 * 1024;
  const repeatedChunk = "X".repeat(512 * 1024);
  const archive = makeArchive({
    "main.tex": String.raw`\input{chunk}`.repeat(33),
    "chunk.tex": repeatedChunk,
  });

  await assert.rejects(
    consolidateProject({ archive, root: "main.tex" }),
    (error) => {
      assert.equal(LIMITS.expandedTextCodeUnits, publishedCodeUnitLimit);
      assert.equal(error.code, "expanded_output_size");
      assert.match(error.message, /main\.tex/u);
      return true;
    },
  );
});

test("accepts one LaTeX source at the exact per-file code-unit boundary", async () => {
  const publishedSourceLimit = 4 * 1024 * 1024;
  const source = "X".repeat(publishedSourceLimit);

  const result = await consolidateProject({
    archive: makeArchive({ "main.tex": source }),
    root: "main.tex",
  });

  assert.equal(LIMITS.sourceTextCodeUnits, publishedSourceLimit);
  assert.equal(result.mainTex, source);
});

test("rejects impossible-size selected main and configured roots before reading them", async (t) => {
  const impossibleUtf8Size = LIMITS.sourceTextCodeUnits * 3 + 4;
  const cases = [
    {
      name: "main.tex",
      configuredRoot: undefined,
      entries: [
        ["main.tex", { path: "main.tex", uncompressedSize: impossibleUtf8Size }],
      ],
      reason: "main.tex",
    },
    {
      name: "configured root",
      configuredRoot: "submission.tex",
      entries: [
        ["main.tex", { path: "main.tex", uncompressedSize: 0 }],
        [
          "submission.tex",
          { path: "submission.tex", uncompressedSize: impossibleUtf8Size },
        ],
      ],
      reason: "configured",
    },
  ];

  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const reads = [];
      const archive = {
        entries: new Map(fixture.entries),
        async readBytes(path) {
          reads.push(["bytes", path]);
          throw new Error(`unexpected archive byte read: ${path}`);
        },
        async readText(path) {
          reads.push(["text", path]);
          throw new Error(`unexpected archive text read: ${path}`);
        },
      };
      const selection = await detectRootDocument(archive, fixture.configuredRoot);

      assert.equal(selection.reason, fixture.reason);
      await assert.rejects(
        consolidateProject({ archive, root: selection.root }),
        (error) => {
          assert.equal(error.code, "source_text_size");
          assert.match(
            error.message,
            new RegExp(selection.root.replace(".", "\\."), "u"),
          );
          return true;
        },
      );
      assert.deepEqual(reads, []);
    });
  }
});

test("accepts the maximum-byte valid UTF-8 root at the code-unit boundary without decoding it twice", async () => {
  const sourceCharacter = "\u0800";
  const source = sourceCharacter.repeat(LIMITS.sourceTextCodeUnits);
  const bytes = encoder.encode(`\uFEFF${source}`);
  let textReads = 0;
  const archive = {
    entries: new Map([
      [
        "main.tex",
        {
          path: "main.tex",
          compressedSize: bytes.byteLength,
          uncompressedSize: bytes.byteLength,
        },
      ],
    ]),
    async readBytes() {
      return bytes.slice();
    },
    async readText() {
      textReads += 1;
      throw new Error("selected root was decoded through the archive twice");
    },
  };

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.equal(bytes.byteLength, LIMITS.sourceTextCodeUnits * 3 + 3);
  assert.equal(result.mainTex.length, LIMITS.sourceTextCodeUnits);
  assert.equal(result.mainTex[0], sourceCharacter);
  assert.equal(result.mainTex.at(-1), sourceCharacter);
  assert.equal(textReads, 0);
});

test("rejects one LaTeX source above the per-file boundary before structural scanning", async () => {
  const publishedSourceLimit = 4 * 1024 * 1024;
  const oversizedMalformedRoot = `${String.raw`\documentclass{`}${"X".repeat(
    publishedSourceLimit + 1 - String.raw`\documentclass{`.length,
  )}`;

  await assert.rejects(
    consolidateProject({
      archive: makeArchive({ "main.tex": oversizedMalformedRoot }),
      root: "main.tex",
    }),
    (error) => {
      assert.equal(error.code, "source_text_size");
      assert.match(error.message, /main\.tex/u);
      return true;
    },
  );
});

test("rejects an oversized transformed support source before scanning it", async () => {
  const publishedSourceLimit = 4 * 1024 * 1024;
  const archive = makeArchive({
    "main.tex": String.raw`\usepackage{local}`,
    "local.sty": "S".repeat(publishedSourceLimit + 1),
  });

  await assert.rejects(
    consolidateProject({ archive, root: "main.tex" }),
    (error) => {
      assert.equal(error.code, "source_text_size");
      assert.match(error.message, /local\.sty/u);
      return true;
    },
  );
});

test("rejects impossible-size transformed support before reading or copying it", async () => {
  const mainTex = String.raw`\usepackage{local}`;
  const mainBytes = encoder.encode(mainTex);
  const impossibleUtf8Size = LIMITS.sourceTextCodeUnits * 3 + 4;
  const supportReads = [];
  const archive = {
    entries: new Map([
      [
        "main.tex",
        {
          path: "main.tex",
          compressedSize: mainBytes.byteLength,
          uncompressedSize: mainBytes.byteLength,
        },
      ],
      [
        "local.sty",
        {
          path: "local.sty",
          compressedSize: impossibleUtf8Size,
          uncompressedSize: impossibleUtf8Size,
        },
      ],
    ]),
    async readBytes(path) {
      if (path === "local.sty") {
        supportReads.push(["bytes", path]);
        throw new Error("oversized support bytes were copied");
      }
      return mainBytes.slice();
    },
    async readText(path) {
      if (path === "local.sty") {
        supportReads.push(["text", path]);
        throw new Error("oversized support bytes were decoded");
      }
      return mainTex;
    },
  };

  await assert.rejects(
    consolidateProject({ archive, root: "main.tex" }),
    (error) => {
      assert.equal(error.code, "source_text_size");
      assert.match(error.message, /local\.sty/u);
      return true;
    },
  );
  assert.deepEqual(supportReads, []);
});

test("reuses copied transformed-support bytes instead of decoding the entry twice", async () => {
  const base = makeArchive({
    "main.tex": String.raw`\usepackage{local}`,
    "local.sty": String.raw`\ProvidesPackage{local}`,
  });
  let supportTextReads = 0;
  const archive = {
    ...base,
    async readText(path) {
      if (path === "local.sty") {
        supportTextReads += 1;
        throw new Error("transformed support was decoded twice");
      }
      return base.readText(path);
    },
  };

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.equal(supportTextReads, 0);
  assert.equal(result.attachments.has("attachments/local.sty"), true);
});

test("rejects oversized active and inferred bibliography text before parsing", async (t) => {
  const oversizedBibliography = "B".repeat(LIMITS.sourceTextCodeUnits + 1);
  const cases = [
    ["active", String.raw`\bibliography{refs}`],
    ["inferred", "No bibliography declaration"],
  ];

  for (const [name, mainTex] of cases) {
    await t.test(name, async () => {
      const archive = makeArchive({
        "main.tex": mainTex,
        "refs.bib": oversizedBibliography,
      });

      await assert.rejects(
        consolidateProject({ archive, root: "main.tex" }),
        (error) => {
          assert.equal(error.code, "source_text_size");
          assert.match(error.message, /refs\.bib/u);
          return true;
        },
      );
    });
  }
});

test("replaces many attachment markers without a whole-document pass per marker", async () => {
  const files = {};
  const commands = [];
  for (let index = 0; index < 512; index += 1) {
    const path = `assets/asset-${index}.png`;
    files[path] = encoder.encode(`ASSET ${index}`);
    commands.push(String.raw`\includegraphics{${path}}`);
  }
  files["main.tex"] = commands.join("\n");

  const originalReplaceAll = String.prototype.replaceAll;
  let markerWidePasses = 0;
  String.prototype.replaceAll = function instrumentMarkerPass(search, replacement) {
    if (
      typeof search === "string" &&
      search.startsWith("\uE000FLATTEX_ATTACHMENT_")
    ) {
      markerWidePasses += 1;
    }
    return Reflect.apply(originalReplaceAll, this, [search, replacement]);
  };

  let result;
  try {
    result = await consolidateProject({
      archive: makeArchive(files),
      root: "main.tex",
    });
  } finally {
    String.prototype.replaceAll = originalReplaceAll;
  }

  assert.equal(markerWidePasses, 0);
  assert.equal(result.summary.attachmentsIncluded, 512);
  assert.doesNotMatch(result.mainTex, /\uE000FLATTEX_ATTACHMENT_/u);
});

test("preserves malformed marker-like source text without hiding a later attachment marker", async () => {
  const markerLikeText = "\uE000FLATTEX_ATTACHMENT_NOT_A_MARKER";
  const archive = makeArchive({
    "main.tex": `${markerLikeText}${String.raw`\includegraphics{figure}`}`,
    "figure.png": encoder.encode("FIGURE"),
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.equal(result.mainTex.startsWith(markerLikeText), true);
  assert.match(result.mainTex, /\\includegraphics\{attachments\/figure\.png\}/u);
});

test("preserves a predictable marker literal while generated output stays deterministic", async () => {
  const predictableMarker = "\uE000FLATTEX_ATTACHMENT_0\uE001";
  const archive = makeArchive({
    "main.tex": `${predictableMarker}${String.raw`\includegraphics{figure}`}`,
    "figure.png": encoder.encode("FIGURE"),
  });

  const first = await consolidateProject({ archive, root: "main.tex" });
  const second = await consolidateProject({ archive, root: "main.tex" });

  assert.equal(first.mainTex.startsWith(predictableMarker), true);
  assert.match(first.mainTex, /\\includegraphics\{attachments\/figure\.png\}/u);
  assert.equal(first.mainTex, second.mainTex);
});

test("rejects an over-limit long marker replacement before building the final string", async () => {
  const doubledDirectoryUnit = "ﬀ";
  const longDirectory = doubledDirectoryUnit.repeat(5_000);
  const root = `${longDirectory}/main.tex`;
  const archive = makeArchive({
    [root]: `${String.raw`\usepackage{local}`.repeat(1_700)}${String.raw`\input{other-child}`}`,
    [`${longDirectory}/local.sty`]: String.raw`\ProvidesPackage{local}`,
    "other-child.tex": String.raw`\usepackage{other/local}`,
    "other/local.sty": String.raw`\ProvidesPackage{local}`,
  });

  const originalReplaceAll = String.prototype.replaceAll;
  String.prototype.replaceAll = function rejectOversizedMarkerPass(search, replacement) {
    if (
      typeof search === "string" &&
      search.startsWith("\uE000FLATTEX_ATTACHMENT_")
    ) {
      const error = new Error("whole-document marker replacement was attempted");
      error.code = "marker_replaceall_called";
      throw error;
    }
    return Reflect.apply(originalReplaceAll, this, [search, replacement]);
  };

  try {
    await assert.rejects(
      consolidateProject({ archive, root }),
      (error) => {
        assert.equal(error.code, "expanded_output_size");
        assert.match(error.message, /main\.tex/u);
        return true;
      },
    );
  } finally {
    String.prototype.replaceAll = originalReplaceAll;
  }
});

test("rejects a selected root whose bytes are not valid UTF-8", async () => {
  const archive = makeArchive({
    "main.tex": new Uint8Array([0x5c, 0x64, 0x6f, 0x63, 0xff]),
  });

  await assert.rejects(
    consolidateProject({ archive, root: "main.tex" }),
    (error) => {
      assert.equal(error.code, "unreadable_root_encoding");
      assert.match(error.message, /main\.tex/u);
      return true;
    },
  );
});

test("preserves archive extraction diagnostics while validating root encoding", async () => {
  const extractionError = Object.assign(new Error("archive_extraction_error: main.tex"), {
    code: "archive_extraction_error",
  });
  const archive = {
    entries: new Map([["main.tex", { path: "main.tex" }]]),
    async readBytes() {
      throw extractionError;
    },
    async readText() {
      return "";
    },
  };

  await assert.rejects(
    consolidateProject({ archive, root: "main.tex" }),
    (error) => error === extractionError,
  );
});

test("rejects a selected root with an unterminated structural document command", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article
\begin{document}`,
  });

  await assert.rejects(
    consolidateProject({ archive, root: "main.tex" }),
    (error) => {
      assert.equal(error.code, "structurally_unscannable_root");
      assert.match(error.message, /main\.tex/u);
      return true;
    },
  );
});

test("preserves a selected missing include while silently excluding an unselected missing include", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\includeonly{selected}
\begin{document}
\include{selected}
\include{unselected}
\end{document}`,
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\\include\{selected\}/u);
  assert.match(result.mainTex, /excluded by \\includeonly: \\include\{unselected\}/u);
  assert.equal(result.summary.unresolvedReferences, 1);
  assert.deepEqual(
    result.warnings
      .filter(({ code }) => code === "unresolved_source")
      .map(({ reference }) => reference),
    ["selected"],
  );
});

test("preserves and warns about an unterminated dependency group without traversing its contents", async () => {
  const malformedSource = `${String.raw`\documentclass{article}
\begin{document}
\input{broken
\includegraphics{nested-but-not-active.png}`}${"x".repeat(1024)}`;
  const archive = makeArchive({
    "main.tex": malformedSource,
    "nested-but-not-active.png": encoder.encode("NOT ACTIVE"),
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\\input\{broken/u);
  assert.match(result.mainTex, /\\includegraphics\{nested-but-not-active\.png\}/u);
  assert.deepEqual([...result.attachments], []);
  assert.equal(result.summary.unresolvedReferences, 1);
  assert.deepEqual(
    result.warnings
      .filter(({ code }) => code === "malformed_dependency")
      .map(({ command, path }) => [command, path]),
    [["input", "main.tex"]],
  );
  const warning = result.warnings.find(({ code }) => code === "malformed_dependency");
  assert.equal(warning.raw.length <= 256, true);
  assert.equal(warning.truncated, true);
  assert.equal(Number.isInteger(warning.offset), true);
});

test("warns when a multi-argument dependency command is missing a later group", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}\import{parts}\end{document}`,
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\\import\{parts\}/u);
  assert.equal(result.summary.unresolvedReferences, 1);
  assert.equal(
    result.warnings.some(
      ({ code, command }) => code === "malformed_dependency" && command === "import",
    ),
    true,
  );
});

test("strips a subfile document wrapper and retains include page-boundary semantics", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}
\subfile{parts/standalone}
\include{parts/appendix}
\end{document}`,
    "parts/standalone.tex": String.raw`\documentclass{standalone}
\usepackage{preamble-only}
\begin{document}
SUBFILE BODY
\input{parts/piece}
\end{document}
SUBFILE TRAILER`,
    "parts/piece.tex": "SUBFILE PIECE",
    "parts/appendix.tex": "APPENDIX BODY",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /SUBFILE BODY/u);
  assert.match(result.mainTex, /SUBFILE PIECE/u);
  assert.doesNotMatch(result.mainTex, /documentclass\{standalone\}|preamble-only|SUBFILE TRAILER/u);
  assert.match(
    result.mainTex,
    /\\clearpage\s*% BEGIN inlined: parts\/appendix\.tex[\s\S]*APPENDIX BODY[\s\S]*% END inlined: parts\/appendix\.tex\s*\\clearpage/u,
  );
});

test("delimits the trailing clearpage when source follows an include on the same line", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\include{part}AFTER`,
    "part.tex": "PART BODY",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\\clearpage\nAFTER/u);
  assert.doesNotMatch(result.mainTex, /\\clearpageAFTER/u);
});

test("carries import and subimport directories through nested source traversal", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}\import{volume}{chapter}\end{document}`,
    "root-shared.tex": "ROOT SHARED",
    "volume/chapter.tex": String.raw`CHAPTER
\input{root-shared}
\input{local}
\subimport{sub}{detail}`,
    "volume/root-shared.tex": "WRONG IMPORT-LOCAL SHARED",
    "volume/local.tex": "IMPORT-CONTEXT FALLBACK",
    "volume/sub/detail.tex": String.raw`DETAIL
\subimport{deep/}{leaf}`,
    "volume/sub/deep/leaf.tex": "DEEPLY IMPORTED LEAF",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /BEGIN inlined: volume\/chapter\.tex/u);
  assert.match(result.mainTex, /ROOT SHARED/u);
  assert.doesNotMatch(result.mainTex, /WRONG IMPORT-LOCAL SHARED/u);
  assert.match(result.mainTex, /IMPORT-CONTEXT FALLBACK/u);
  assert.match(result.mainTex, /BEGIN inlined: volume\/sub\/detail\.tex/u);
  assert.match(result.mainTex, /BEGIN inlined: volume\/sub\/deep\/leaf\.tex/u);
  assert.deepEqual(result.warnings, []);
});

test("rewrites a non-source import as a direct reference to its flattened support attachment", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}\import{config/}{local.def}\end{document}`,
    "config/local.def": String.raw`\def\LocalSetting{ready}`,
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\\input\{attachments\/local\.def\}/u);
  assert.doesNotMatch(result.mainTex, /\\import\{config\/\}/u);
  assert.deepEqual([...result.attachments.keys()], ["attachments/local.def"]);
});

test("merges bibliography declarations in encounter order, rewrites one declaration, and preserves unresolved declarations", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}
\bibliography{bib/first,bib/second}
\input{sections/citations}
\bibliography{missing}
\end{document}`,
    "sections/citations.tex": String.raw`CITATIONS
\addbibresource{local.bib}
\addbibresource{absent.bib}`,
    "bib/first.bib": "@article{first, title={First}}",
    "bib/second.bib": "@article{second, title={Second}}",
    "sections/local.bib": "@article{third, title={Third}}",
    "unused/old.bib": "@article{old, title={Old}}",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });
  const positions = ["{first,", "{second,", "{third,"].map((needle) =>
    result.referencesBib.indexOf(needle),
  );

  assert.equal(positions.every((position) => position >= 0), true);
  assert.deepEqual(positions, [...positions].sort((left, right) => left - right));
  assert.doesNotMatch(result.referencesBib, /\{old,/u);
  assert.match(result.mainTex, /\\bibliography\{references\}/u);
  assert.match(result.mainTex, /merged bibliography declaration[^\n]*sections\/local\.bib/u);
  assert.match(result.mainTex, /\\bibliography\{missing\}/u);
  assert.match(result.mainTex, /\\addbibresource\{absent\.bib\}/u);
  assert.deepEqual(result.summary.bibliographyFiles, [
    "bib/first.bib",
    "bib/second.bib",
    "sections/local.bib",
  ]);
  assert.equal(result.summary.bibliographyEntryCount, 3);
  assert.equal(result.summary.bibliographyInferred, false);
  assert.equal(warningCodes(result).includes("mixed_bibliography_systems"), true);
  assert.equal(warningCodes(result).filter((code) => code === "unresolved_bibliography").length, 2);
  assertNoSourceAttachments(result);
});

test("keeps unresolved members of partially merged bibliography declarations active", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}
\bibliography{bib/found, bib/missing}AFTER_FIRST
\bibliography{bib/later,bib/still-missing}AFTER_LATER\end{document}`,
    "bib/found.bib": "@article{found, title={Found}}",
    "bib/later.bib": "@article{later, title={Later}}",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\bibliography\{references, bib\/missing\}AFTER_FIRST/u,
  );
  assert.match(
    result.mainTex,
    /% FlatTeX: merged bibliography declaration[^\n]*\n\\bibliography\{bib\/still-missing\}AFTER_LATER\\end\{document\}/u,
  );
  assert.doesNotMatch(
    result.mainTex,
    /unresolved bibliography declaration preserved/u,
  );
  assert.match(result.referencesBib, /\{found,/u);
  assert.match(result.referencesBib, /\{later,/u);
  assert.equal(
    warningCodes(result).filter((code) => code === "unresolved_bibliography").length,
    2,
  );
});

test("infers bibliography resources in normalized path order only when no declaration is active", async () => {
  const archive = makeArchive([
    [
      "main.tex",
      String.raw`\documentclass{article}\begin{document}NO DECLARATION\end{document}`,
    ],
    ["z-last.bib", "@article{last, title={Last}}"],
    ["a-first.bib", "@article{first, title={First}}"],
    ["nested/middle.bib", "@article{middle, title={Middle}}"],
  ]);

  const result = await consolidateProject({ archive, root: "main.tex" });
  const positions = ["{first,", "{middle,", "{last,"].map((needle) =>
    result.referencesBib.indexOf(needle),
  );

  assert.deepEqual(positions, [...positions].sort((left, right) => left - right));
  assert.deepEqual(result.summary.bibliographyFiles, [
    "a-first.bib",
    "nested/middle.bib",
    "z-last.bib",
  ]);
  assert.equal(result.summary.bibliographyInferred, true);
  assert.equal(warningCodes(result).includes("bibliography_inferred"), true);
  assertNoSourceAttachments(result);
});

test("warns about mixed bibliography systems even when both static declarations are unresolved", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}
\bibliography{missing-one}
\addbibresource{missing-two.bib}
\end{document}`,
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\\bibliography\{missing-one\}/u);
  assert.match(result.mainTex, /\\addbibresource\{missing-two\.bib\}/u);
  assert.equal(result.referencesBib, "% No bibliography entries.\n");
  assert.equal(result.summary.bibliographyInferred, false);
  assert.equal(result.summary.unresolvedReferences, 2);
  assert.equal(warningCodes(result).includes("mixed_bibliography_systems"), true);
});

test("uses inferred bibliography fallback when the active declaration is dynamic rather than static", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}\bibliography{\database}\end{document}`,
    "b.bib": "@article{second, title={Second}}",
    "a.bib": "@article{first, title={First}}",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\\bibliography\{\\database\}/u);
  assert.equal(result.summary.bibliographyInferred, true);
  assert.deepEqual(result.summary.bibliographyFiles, ["a.bib", "b.bib"]);
  assert.equal(result.referencesBib.indexOf("{first,") < result.referencesBib.indexOf("{second,"), true);
  assert.equal(warningCodes(result).includes("unresolved_bibliography"), true);
  assert.equal(warningCodes(result).includes("bibliography_inferred"), true);
});

test("resolves only reachable media, applies PDF-oriented extension preference, and preserves unresolved media", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\graphicspath{{alternate-figures/}}
\begin{document}
\includegraphics[width=.5\textwidth]{figures/diagram}
\input{sections/media}
\includepdf{appendices/supplement}
\includepdf{appendices/not-a-pdf}
\includegraphics{figures/my image.png}
\includegraphics{from-graphicspath}
\includegraphics{missing-image}
\end{document}`,
    "sections/media.tex": String.raw`\includegraphics{root-logo}
\includegraphics{nearby}`,
    "figures/diagram.pdf": encoder.encode("PDF DIAGRAM"),
    "figures/diagram.png": encoder.encode("PNG DIAGRAM"),
    "root-logo.png": encoder.encode("ROOT LOGO"),
    "sections/root-logo.png": encoder.encode("WRONG LOCAL LOGO"),
    "sections/nearby.jpg": encoder.encode("NEARBY JPG"),
    "appendices/supplement.pdf": encoder.encode("SUPPLEMENT PDF"),
    "appendices/not-a-pdf.png": encoder.encode("PNG IS NOT A PDF"),
    "figures/my image.png": encoder.encode("SPACED IMAGE"),
    "alternate-figures/from-graphicspath.pdf": encoder.encode("GRAPHICSPATH IMAGE"),
    "unused.png": encoder.encode("UNUSED"),
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\includegraphics\[width=\.5\\textwidth\]\{attachments\/diagram\.pdf\}/u,
  );
  assert.match(result.mainTex, /\\includegraphics\{attachments\/root-logo\.png\}/u);
  assert.match(result.mainTex, /\\includegraphics\{attachments\/nearby\.jpg\}/u);
  assert.match(result.mainTex, /\\includepdf\{attachments\/supplement\.pdf\}/u);
  assert.match(result.mainTex, /\\includepdf\{appendices\/not-a-pdf\}/u);
  assert.match(result.mainTex, /\\includegraphics\{attachments\/my_image\.png\}/u);
  assert.match(
    result.mainTex,
    /\\includegraphics\{attachments\/from-graphicspath\.pdf\}/u,
  );
  assert.match(result.mainTex, /\\includegraphics\{missing-image\}/u);
  assert.deepEqual([...result.attachments.keys()].sort(), [
    "attachments/diagram.pdf",
    "attachments/from-graphicspath.pdf",
    "attachments/my_image.png",
    "attachments/nearby.jpg",
    "attachments/root-logo.png",
    "attachments/supplement.pdf",
  ]);
  assert.deepEqual(result.attachments.get("attachments/diagram.pdf"), encoder.encode("PDF DIAGRAM"));
  assert.equal(result.attachments.has("attachments/diagram.png"), false);
  assert.equal(result.attachments.has("attachments/not-a-pdf.png"), false);
  assert.equal(result.attachments.has("attachments/unused.png"), false);
  assert.equal(warningCodes(result).includes("ambiguous_media"), true);
  assert.equal(warningCodes(result).includes("unresolved_media"), true);
  assert.equal(result.summary.attachmentsIncluded, 6);
  assert.equal(result.summary.attachmentsRenamed, 1);
  assertNoSourceAttachments(result);
});

test("does not accept command-incompatible explicit extensions as local resources", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{wrong.sty}
\usepackage{also.cls}
\begin{document}
\includegraphics{figure.tex}
\bibliography{refs.txt}
\bibliographystyle{bad.sty}
\end{document}`,
    "wrong.sty": "WRONG CLASS TYPE",
    "also.cls": "WRONG PACKAGE TYPE",
    "figure.tex": "WRONG MEDIA TYPE",
    "refs.txt": "@article{wrong, title={Wrong bibliography type}}",
    "bad.sty": "WRONG BST TYPE",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.deepEqual([...result.attachments], []);
  assert.equal(result.referencesBib, "% No bibliography entries.\n");
  for (const command of [
    String.raw`\documentclass{wrong.sty}`,
    String.raw`\usepackage{also.cls}`,
    String.raw`\includegraphics{figure.tex}`,
    String.raw`\bibliography{refs.txt}`,
    String.raw`\bibliographystyle{bad.sty}`,
  ]) {
    assert.equal(result.mainTex.includes(command), true, command);
  }
  assert.equal(result.summary.unresolvedReferences, 5);
  assertNoSourceAttachments(result);
});

test("assigns stable parent-prefixed flat names to every colliding basename", async () => {
  const root = String.raw`\documentclass{article}
\begin{document}
\includegraphics{b/plot.png}
\includegraphics{a/plot.png}
\includegraphics{a-b/logo.png}
\includegraphics{a b/logo.png}
\end{document}`;
  const pairs = [
    ["main.tex", root],
    ["b/plot.png", encoder.encode("B PLOT")],
    ["a/plot.png", encoder.encode("A PLOT")],
    ["a-b/logo.png", encoder.encode("DASH LOGO")],
    ["a b/logo.png", encoder.encode("SPACE LOGO")],
  ];

  const first = await consolidateProject({ archive: makeArchive(pairs), root: "main.tex" });
  const second = await consolidateProject({
    archive: makeArchive([pairs[0], ...pairs.slice(1).reverse()]),
    root: "main.tex",
  });
  const firstNames = [...first.attachments.keys()].sort();
  const secondNames = [...second.attachments.keys()].sort();

  assert.deepEqual(firstNames, secondNames);
  assert.equal(firstNames.includes("attachments/a_plot.png"), true);
  assert.equal(firstNames.includes("attachments/b_plot.png"), true);
  assert.equal(new Set(firstNames).size, 4);
  assert.equal(firstNames.every((name) => name.split("/").length === 2), true);
  assert.equal(first.summary.attachmentsRenamed, 4);
  assert.deepEqual(
    first.summary.attachmentRenameMap,
    second.summary.attachmentRenameMap,
  );
  assert.equal(
    first.summary.attachmentRenameMap["a/plot.png"],
    "attachments/a_plot.png",
  );
  assert.equal(
    first.summary.attachmentRenameMap["b/plot.png"],
    "attachments/b_plot.png",
  );
  assert.deepEqual(
    Object.keys(first.summary.attachmentRenameMap).sort(),
    ["a b/logo.png", "a-b/logo.png", "a/plot.png", "b/plot.png"],
  );
  for (const name of firstNames) assert.match(first.mainTex, new RegExp(name.replace(".", "\\."), "u"));
});

test("collects and rewrites a recursive local class, package, and BST support graph", async () => {
  const progress = [];
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{styles/report}
\usepackage{styles/local,amsmath}
\begin{document}
LOCAL SUPPORT
\bibliographystyle{styles/custom}
\end{document}`,
    "styles/report.cls": String.raw`\NeedsTeXFormat{LaTeX2e}
\RequirePackage{nested/helper}
\input{fragments/class-body.tex}`,
    "styles/local.sty": String.raw`\ProvidesPackage{local}
\includegraphics{assets/package-logo}`,
    "styles/nested/helper.sty": String.raw`\ProvidesPackage{helper}
\input{styles/fragments/helper-body.tex}`,
    "styles/fragments/class-body.tex": String.raw`\newcommand{\ClassBody}{ready}
\input{shared}`,
    "styles/shared.tex": "WRONG SUPPORT ROOT-DIRECTORY BODY",
    "styles/fragments/shared.tex": "RIGHT SUPPORT INCLUDING-DIRECTORY BODY",
    "styles/fragments/helper-body.tex": String.raw`\newcommand{\HelperBody}{ready}`,
    "assets/package-logo.pdf": encoder.encode("PACKAGE LOGO"),
    "styles/custom.bst": "ENTRY { author } {} { label }",
    "styles/unused.sty": "UNUSED STYLE",
    "assets/unused.pdf": encoder.encode("UNUSED MEDIA"),
  });

  const result = await consolidateProject({
    archive,
    root: "main.tex",
    onProgress(event) {
      progress.push(event);
    },
  });

  assert.match(result.mainTex, /\\documentclass\{attachments\/report\}/u);
  assert.match(result.mainTex, /\\usepackage\{attachments\/local,amsmath\}/u);
  assert.match(result.mainTex, /\\bibliographystyle\{attachments\/custom\}/u);
  assert.match(result.mainTex, /FlatTeXAttachmentPath/u);
  assert.deepEqual([...result.attachments.keys()].sort(), [
    "attachments/custom.bst",
    "attachments/helper.sty",
    "attachments/local.sty",
    "attachments/package-logo.pdf",
    "attachments/report.cls",
  ]);

  const reportClass = decoder.decode(result.attachments.get("attachments/report.cls"));
  const helperPackage = decoder.decode(result.attachments.get("attachments/helper.sty"));
  const localPackage = decoder.decode(result.attachments.get("attachments/local.sty"));
  assert.match(reportClass, /\\RequirePackage\{attachments\/helper\}/u);
  assert.match(reportClass, /BEGIN inlined: styles\/fragments\/class-body\.tex/u);
  assert.match(reportClass, /\\newcommand\{\\ClassBody\}\{ready\}/u);
  assert.match(reportClass, /RIGHT SUPPORT INCLUDING-DIRECTORY BODY/u);
  assert.doesNotMatch(reportClass, /WRONG SUPPORT ROOT-DIRECTORY BODY/u);
  assert.match(helperPackage, /BEGIN inlined: styles\/fragments\/helper-body\.tex/u);
  assert.match(helperPackage, /\\newcommand\{\\HelperBody\}\{ready\}/u);
  assert.match(localPackage, /\\includegraphics\{attachments\/package-logo\.pdf\}/u);
  assert.equal(result.attachments.has("attachments/unused.sty"), false);
  assert.equal(result.attachments.has("attachments/unused.pdf"), false);
  assert.equal(progress.some(({ phase, path }) => phase === "attachment" && path === "styles/report.cls"), true);
  assertNoSourceAttachments(result);
});

test("renames TeX-like files used only as displayed listings to safe text attachments", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\usepackage{listings}
\begin{document}
\lstinputlisting[language=TeX]{examples/demo.tex}
\VerbatimInput{examples/legacy.ltx}
\end{document}`,
    "examples/demo.tex": String.raw`\section{Displayed, not inlined}`,
    "examples/legacy.ltx": String.raw`\input{also-displayed}`,
    "also-displayed.tex": "MUST NOT BE REACHED",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\lstinputlisting\[language=TeX\]\{attachments\/demo\.tex\.txt\}/u,
  );
  assert.match(result.mainTex, /\\VerbatimInput\{attachments\/legacy\.ltx\.txt\}/u);
  assert.deepEqual([...result.attachments.keys()].sort(), [
    "attachments/demo.tex.txt",
    "attachments/legacy.ltx.txt",
  ]);
  assert.equal(decoder.decode(result.attachments.get("attachments/demo.tex.txt")), String.raw`\section{Displayed, not inlined}`);
  assert.doesNotMatch(result.mainTex, /MUST NOT BE REACHED/u);
  assertNoSourceAttachments(result);
});

test("warns when an extensionless listing matches multiple display files", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}\lstinputlisting{samples/code}\end{document}`,
    "samples/code.tex": "PREFERRED DISPLAY SOURCE",
    "samples/code.ltx": "UNSELECTED DISPLAY SOURCE",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\lstinputlisting\{attachments\/code\.tex\.txt\}/u,
  );
  assert.deepEqual([...result.attachments.keys()], ["attachments/code.tex.txt"]);
  assert.equal(warningCodes(result).includes("ambiguous_listing"), true);
  assertNoSourceAttachments(result);
});

test("discovers extra attachment commands only in active nonliteral source ranges", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}
\iffalse
  \ifthenelse{a}{b}{c}
  \lstinputlisting{ignored-false.tex}
\else
  \lstinputlisting{kept.tex}
\fi
\begin% comment between the command and group
{verbatim}
  \lstinputlisting{ignored-verbatim.tex}
\end{verbatim}
\end{document}`,
    "ignored-false.tex": "FALSE LISTING",
    "kept.tex": "ACTIVE LISTING",
    "ignored-verbatim.tex": "VERBATIM LISTING",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.deepEqual([...result.attachments.keys()], ["attachments/kept.tex.txt"]);
  assert.match(result.mainTex, /\\lstinputlisting\{attachments\/kept\.tex\.txt\}/u);
  assert.doesNotMatch(result.mainTex, /attachments\/ignored/u);
  assertNoSourceAttachments(result);
});

test("does not traverse dependencies before a TeX-aware literal environment closer", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\begin{document}
\begin{verbatim}
\\end{verbatim}
\input{hidden-source}
\lstinputlisting{hidden-listing.txt}
\end% closer comment with { braces }
  {verbatim}
\input{visible-source}
\end{document}`,
    "hidden-source.tex": "HIDDEN SOURCE",
    "hidden-listing.txt": "HIDDEN LISTING",
    "visible-source.tex": "VISIBLE SOURCE",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /VISIBLE SOURCE/u);
  assert.doesNotMatch(result.mainTex, /BEGIN inlined: hidden-source\.tex/u);
  assert.deepEqual([...result.attachments.keys()], []);
});

test("rewrites comment-separated required arguments without consuming comment braces", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\usepackage% support separator } deceptive {
  {local}
\begin{document}
\includegraphics% media separator } deceptive {
  {figure}
\bibliography% bibliography separator } deceptive {
  {refs}
\lstinputlisting% listing separator } deceptive {
  {sample.txt}
\end{document}`,
    "local.sty": String.raw`\ProvidesPackage{local}`,
    "figure.png": encoder.encode("FIGURE"),
    "refs.bib": "@book{ref, title={Reference}}",
    "sample.txt": "SAMPLE",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /\{attachments\/local\}/u);
  assert.match(result.mainTex, /\{attachments\/figure\.png\}/u);
  assert.match(result.mainTex, /\{references\}/u);
  assert.match(result.mainTex, /\{attachments\/sample\.txt\}/u);
  assert.equal(count(result.mainTex, /separator \} deceptive \{/gu), 4);
});

test("rewrites comment-separated optional and required font arguments", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\setmainfont% before options } deceptive {
  [Path=fonts/,BoldFont=Face-Bold.otf]% before face } deceptive {
  {Face-Regular.otf}
\begin{document}Fonts\end{document}`,
    "fonts/Face-Regular.otf": encoder.encode("REGULAR"),
    "fonts/Face-Bold.otf": encoder.encode("BOLD"),
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\[BoldFont=attachments\/Face-Bold\.otf\][\s\S]*\{attachments\/Face-Regular\.otf\}/u,
  );
  assert.equal(count(result.mainTex, /deceptive \{/gu), 2);
});

test("resolves a listing whose semantic filename is split by a comment", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\lstinputlisting{sample% filename comment
.txt}`,
    "sample.txt": "SAMPLE LISTING",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\lstinputlisting\{attachments\/sample\.txt\}/u,
  );
  assert.equal(
    decoder.decode(result.attachments.get("attachments/sample.txt")),
    "SAMPLE LISTING",
  );
});

test("resolves font paths and names whose semantic values are split by comments", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\setmainfont[Path=fonts/% path comment
]{Face-% face comment
Regular.otf}`,
    "fonts/Face-Regular.otf": encoder.encode("REGULAR FONT"),
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\setmainfont\{attachments\/Face-Regular\.otf\}/u,
  );
  assert.deepEqual([...result.attachments.keys()], [
    "attachments/Face-Regular.otf",
  ]);
});

test("resolves a language mapping whose local lbx path is split by a comment", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\DeclareLanguageMapping{english}{local/% path comment
custom}`,
    "local/custom.lbx": String.raw`\ProvidesFile{custom.lbx}`,
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\DeclareLanguageMapping\{english\}\{attachments\/custom\}/u,
  );
  assert.equal(result.attachments.has("attachments/custom.lbx"), true);
});

test("resolves normal fontspec Path and face options including leading-control declarations", async () => {
  const dynamicCommand = String.raw`\setmonofont[Path=\FontPath,BoldFont=Mono-Bold.ttf]{Mono-Regular.ttf}`;
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\setmainfont[Path=fonts/,BoldFont=Main-Bold.ttf,ItalicFont={Main-Italic.otf}]{Main-Regular}
\setsansfont[Path=sans/,Extension=.otf,BoldFont=Sans-Bold]{Sans-Regular}
\newfontface\Display[Path=faces/,BoldFont=Display-Bold.otf]{Display-Regular.otf}
\newfontfamily\Body[Path=family/]{Family-Regular.ttf}
${dynamicCommand}
\begin{document}Fonts\end{document}`,
    "fonts/Main-Regular.otf": encoder.encode("MAIN REGULAR OTF"),
    "fonts/Main-Regular.ttf": encoder.encode("UNSELECTED MAIN TTF"),
    "fonts/Main-Bold.ttf": encoder.encode("MAIN BOLD"),
    "fonts/Main-Italic.otf": encoder.encode("MAIN ITALIC"),
    "sans/Sans-Regular.otf": encoder.encode("SANS REGULAR"),
    "sans/Sans-Bold.otf": encoder.encode("SANS BOLD"),
    "faces/Display-Regular.otf": encoder.encode("DISPLAY REGULAR"),
    "faces/Display-Bold.otf": encoder.encode("DISPLAY BOLD"),
    "family/Family-Regular.ttf": encoder.encode("FAMILY REGULAR"),
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\setmainfont\[BoldFont=attachments\/Main-Bold\.ttf,ItalicFont=\{attachments\/Main-Italic\.otf\}\]\{attachments\/Main-Regular\.otf\}/u,
  );
  assert.match(
    result.mainTex,
    /\\setsansfont\[BoldFont=attachments\/Sans-Bold\.otf\]\{attachments\/Sans-Regular\.otf\}/u,
  );
  assert.match(
    result.mainTex,
    /\\newfontface\\Display\[BoldFont=attachments\/Display-Bold\.otf\]\{attachments\/Display-Regular\.otf\}/u,
  );
  assert.match(
    result.mainTex,
    /\\newfontfamily\\Body\{attachments\/Family-Regular\.ttf\}/u,
  );
  assert.equal(result.mainTex.includes(dynamicCommand), true);
  assert.deepEqual([...result.attachments.keys()].sort(), [
    "attachments/Display-Bold.otf",
    "attachments/Display-Regular.otf",
    "attachments/Family-Regular.ttf",
    "attachments/Main-Bold.ttf",
    "attachments/Main-Italic.otf",
    "attachments/Main-Regular.otf",
    "attachments/Sans-Bold.otf",
    "attachments/Sans-Regular.otf",
  ]);
  assert.equal(result.attachments.has("attachments/Main-Regular.ttf"), false);
  assert.equal(warningCodes(result).includes("ambiguous_font"), true);
  assert.equal(warningCodes(result).includes("unresolved_attachment"), true);
  assertNoSourceAttachments(result);
});

test("resolves fontspec star face patterns when UprightFont supplies the regular file", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\setmainfont[Path=fonts/,Extension=.otf,UprightFont=Family-Regular,BoldFont=*-Bold,ItalicFont=*-Italic]{Family}
\begin{document}Pattern fonts\end{document}`,
    "fonts/Family-Regular.otf": encoder.encode("FAMILY UPRIGHT"),
    "fonts/Family-Bold.otf": encoder.encode("FAMILY BOLD"),
    "fonts/Family-Italic.otf": encoder.encode("FAMILY ITALIC"),
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\setmainfont\[UprightFont=attachments\/Family-Regular\.otf,BoldFont=attachments\/Family-Bold\.otf,ItalicFont=attachments\/Family-Italic\.otf\]\{Family\}/u,
  );
  assert.deepEqual([...result.attachments.keys()].sort(), [
    "attachments/Family-Bold.otf",
    "attachments/Family-Italic.otf",
    "attachments/Family-Regular.otf",
  ]);
  assert.equal(result.summary.unresolvedReferences, 0);
  assertNoSourceAttachments(result);
});

test("collects custom biblatex language mappings and recursively transforms lbx support", async () => {
  const dynamicMapping = String.raw`\DeclareLanguageMapping{german}{\LanguageFile}`;
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\DeclareLanguageMapping[variant]{english}{local/custom}
${dynamicMapping}
\begin{document}Localized\end{document}`,
    "local/custom.lbx": String.raw`\ProvidesFile{custom.lbx}
\RequireCitationStyle{nested/cite}`,
    "local/nested/cite.cbx": String.raw`\ProvidesFile{cite.cbx}`,
    "unused.lbx": String.raw`\ProvidesFile{unused.lbx}`,
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(
    result.mainTex,
    /\\DeclareLanguageMapping\[variant\]\{english\}\{attachments\/custom\}/u,
  );
  assert.equal(result.mainTex.includes(dynamicMapping), true);
  assert.deepEqual([...result.attachments.keys()].sort(), [
    "attachments/cite.cbx",
    "attachments/custom.lbx",
  ]);
  assert.match(
    decoder.decode(result.attachments.get("attachments/custom.lbx")),
    /\\RequireCitationStyle\{attachments\/cite\}/u,
  );
  assert.equal(warningCodes(result).includes("unresolved_support"), true);
  assertNoSourceAttachments(result);
});

test("omits reachable media with visible placeholders while retaining nonmedia support", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\documentclass{article}
\usepackage{styles/local}
\begin{document}
\includegraphics{figures/photo}
\includegraphics{figures/photo}
\end{document}`,
    "styles/local.sty": String.raw`\ProvidesPackage{local}
\includegraphics{styles/icon.png}`,
    "figures/photo.pdf": encoder.encode("PHOTO"),
    "styles/icon.png": encoder.encode("ICON"),
  });

  const result = await consolidateProject({
    archive,
    root: "main.tex",
    omitMedia: true,
  });

  assert.match(result.mainTex, /providecommand\{\\FlatTeXOmittedAttachment\}/u);
  assert.match(result.mainTex, /\\FlatTeXOmittedAttachment\{figures\/photo\.pdf\}/u);
  assert.doesNotMatch(result.mainTex, /\\includegraphics\{figures\/photo\}/u);
  assert.deepEqual([...result.attachments.keys()], ["attachments/local.sty"]);
  const localPackage = decoder.decode(result.attachments.get("attachments/local.sty"));
  assert.match(localPackage, /\\FlatTeXOmittedAttachment\{styles\/icon\.png\}/u);
  assert.equal(result.summary.attachmentsIncluded, 1);
  assert.equal(result.summary.attachmentsOmitted, 2);
  assert.equal(warningCodes(result).includes("media_omitted"), true);
  assertNoSourceAttachments(result);
});

test("terminates generated trace comments before same-line source continues", async () => {
  const archive = makeArchive({
    "main.tex": String.raw`\includeonly{keep}AFTER_INCLUDEONLY
\input{child}AFTER_INPUT
\include{skip}AFTER_EXCLUDED
\bibliography{a,missing}AFTER_PARTIAL
\bibliography{b}AFTER_LATER\end{document}`,
    "child.tex": String.raw`CHILD\input{cycle}AFTER_CHILD`,
    "cycle.tex": String.raw`CYCLE\input{cycle}AFTER_CYCLE`,
    "a.bib": "@book{a, title={A}}",
    "b.bib": "@book{b, title={B}}",
  });

  const result = await consolidateProject({ archive, root: "main.tex" });

  assert.match(result.mainTex, /% FlatTeX: applied[^\n]*\nAFTER_INCLUDEONLY/u);
  assert.match(result.mainTex, /% END inlined: child\.tex\nAFTER_INPUT/u);
  assert.match(
    result.mainTex,
    /% FlatTeX: circular inclusion omitted[^\n]*\nAFTER_CYCLE/u,
  );
  assert.match(
    result.mainTex,
    /% FlatTeX: excluded by \\includeonly[^\n]*\nAFTER_EXCLUDED/u,
  );
  assert.match(
    result.mainTex,
    /\\bibliography\{references,missing\}AFTER_PARTIAL/u,
  );
  assert.match(
    result.mainTex,
    /% FlatTeX: merged bibliography declaration[^\n]*\nAFTER_LATER\\end\{document\}/u,
  );
});
