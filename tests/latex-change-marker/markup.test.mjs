import assert from "node:assert/strict";
import test from "node:test";

import {
  CHANGE_LIMITS,
} from "../../src/lib/latex-change-marker/constants.mjs";
import { applyChangeMarkup } from "../../src/lib/latex-change-marker/markup.mjs";

function record(mainTex, phrase, {
  id = "change-0001",
  category = "minor",
  sentence,
  occurrence = 0,
} = {}) {
  let start = -1;
  let cursor = 0;
  for (let index = 0; index <= occurrence; index += 1) {
    start = mainTex.indexOf(phrase, cursor);
    cursor = start + phrase.length;
  }
  assert.notEqual(start, -1, phrase);
  const sentenceText = sentence ?? phrase;
  const sentenceStart = mainTex.indexOf(sentenceText, Math.max(0, start - sentenceText.length));
  assert.notEqual(sentenceStart, -1, sentenceText);
  return {
    id,
    autoCategory: category,
    category,
    phraseRange: { start, end: start + phrase.length },
    sentenceRange: {
      start: sentenceStart,
      end: sentenceStart + sentenceText.length,
    },
  };
}

test("markup wraps revised prose and injects readable two-color commands", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}A revised phrase.\end{document}`;
  const change = record(mainTex, "revised phrase", {
    sentence: "A revised phrase.",
  });
  const result = applyChangeMarkup({
    mainTex,
    changes: [change],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.match(result.mainTex, /\\ChangeMarkerMinor\{revised phrase\}/u);
  assert.match(result.mainTex, /0057B8/u);
  assert.match(result.mainTex, /8A1C7C/u);
  assert.match(
    result.mainTex,
    /\\def\\ChangeMarkerHighlightsEnabled\{\} % Comment out this line for clean text\./u,
  );
  assert.equal(
    (
      result.mainTex.match(
        /\\def\\ChangeMarkerHighlightsEnabled\{\} % Comment out this line for clean text\./gu,
      ) ?? []
    ).length,
    1,
  );
  assert.match(
    result.mainTex,
    /\\ifcsname ChangeMarkerHighlightsEnabled\\endcsname[\s\S]*0057B8[\s\S]*\\else[\s\S]*\\long\\def\\ChangeMarkerMinor#1\{#1\}[\s\S]*\\fi/u,
  );
  assert.ok(
    result.mainTex.indexOf("% Change Marker highlighting") <
      result.mainTex.indexOf(String.raw`\begin{document}`),
  );
  assert.doesNotMatch(result.mainTex, /DIFdel|latexdiff|strike|deleted/iu);
  assert.deepEqual(result.summary, {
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
  });
});

test("generated color commands stay protected inside expansion-sensitive metadata", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}\country{USA}\end{document}`;
  const result = applyChangeMarkup({
    mainTex,
    changes: [record(mainTex, "USA")],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.match(
    result.mainTex,
    /\\protected\\def\\ChangeMarkerMinor#1\{\{\\color\[HTML\]\{0057B8\}#1\}\}/u,
  );
  assert.match(result.mainTex, /\\country\{\\ChangeMarkerMinor\{USA\}\}/u);
});

test("one-color mode keeps categories while rendering both commands blue", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}Small change. Large new claim.\end{document}`;
  const changes = [
    record(mainTex, "Small", { id: "change-0001", sentence: "Small change." }),
    record(mainTex, "Large new claim.", {
      id: "change-0002",
      category: "substantial",
      sentence: "Large new claim.",
    }),
  ];
  const result = applyChangeMarkup({
    mainTex,
    changes,
    overrides: new Map(),
    colorMode: "one",
  });

  assert.equal((result.mainTex.match(/0057B8/gu) ?? []).length, 2);
  assert.doesNotMatch(result.mainTex, /8A1C7C/u);
  assert.match(result.mainTex, /\\ChangeMarkerMinor\{Small\}/u);
  assert.match(result.mainTex, /\\ChangeMarkerSubstantial\{Large new claim\.\}/u);
  assert.equal(result.summary.minor, 1);
  assert.equal(result.summary.substantial, 1);
});

test("manual overrides expand substantial marks and leave ignored text untouched", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}A revised phrase. Ignore this word.\end{document}`;
  const changes = [
    record(mainTex, "revised", {
      id: "change-0001",
      sentence: "A revised phrase.",
    }),
    record(mainTex, "Ignore", {
      id: "change-0002",
      sentence: "Ignore this word.",
    }),
  ];
  const result = applyChangeMarkup({
    mainTex,
    changes,
    overrides: new Map([
      ["change-0001", "substantial"],
      ["change-0002", "ignore"],
    ]),
    colorMode: "two",
  });

  assert.match(
    result.mainTex,
    /\\ChangeMarkerSubstantial\{A revised phrase\.\} Ignore this word\./u,
  );
  assert.doesNotMatch(result.mainTex, /ChangeMarkerMinor\{Ignore/u);
  assert.equal(result.summary.substantial, 1);
  assert.equal(result.summary.ignored, 1);
});

test("colliding active definitions receive a deterministic numeric csname suffix", () => {
  const mainTex = String.raw`\documentclass{article}
\newcommand{\ChangeMarkerMinor}[1]{#1}
\expandafter\def\csname ChangeMarkerSubstantial2\endcsname#1{#1}
\begin{document}Revised text.\end{document}`;
  const result = applyChangeMarkup({
    mainTex,
    changes: [record(mainTex, "Revised", { sentence: "Revised text." })],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.deepEqual(result.summary.macroNames, {
    minor: "ChangeMarkerMinor3",
    substantial: "ChangeMarkerSubstantial3",
  });
  assert.match(result.mainTex, /\\csname ChangeMarkerMinor3\\endcsname\{Revised\}/u);
  assert.match(
    result.mainTex,
    /\\protected\\expandafter\\def\\csname ChangeMarkerMinor3\\endcsname#1/u,
  );
  assert.match(
    result.mainTex,
    /\\else[\s\S]*\\long\\expandafter\\def\\csname ChangeMarkerMinor3\\endcsname#1\{#1\}/u,
  );
});

test("a colliding highlight toggle receives a deterministic numeric csname suffix", () => {
  const mainTex = String.raw`\documentclass{article}
\def\ChangeMarkerHighlightsEnabled{}
\begin{document}Revised text.\end{document}`;
  const result = applyChangeMarkup({
    mainTex,
    changes: [record(mainTex, "Revised", { sentence: "Revised text." })],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.deepEqual(result.summary.macroNames, {
    minor: "ChangeMarkerMinor2",
    substantial: "ChangeMarkerSubstantial2",
  });
  assert.match(
    result.mainTex,
    /\\expandafter\\def\\csname ChangeMarkerHighlightsEnabled2\\endcsname\{\} % Comment out this line for clean text\./u,
  );
  assert.match(
    result.mainTex,
    /\\ifcsname ChangeMarkerHighlightsEnabled2\\endcsname/u,
  );
});

test("commented collision lookalikes do not rename the generated commands", () => {
  const mainTex = String.raw`\documentclass{article}
% \newcommand{\ChangeMarkerMinor}[1]{#1}
\begin{document}Revised text.\end{document}`;
  const result = applyChangeMarkup({
    mainTex,
    changes: [record(mainTex, "Revised", { sentence: "Revised text." })],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.equal(result.summary.macroNames.minor, "ChangeMarkerMinor");
  assert.match(result.mainTex, /\\ChangeMarkerMinor\{Revised\}/u);
});

test("xparse and robust-command definitions count as active macro collisions", () => {
  for (const definition of [
    String.raw`\DeclareDocumentCommand{\ChangeMarkerMinor}{m}{OLD:#1}`,
    String.raw`\DeclareExpandableDocumentCommand{\ChangeMarkerMinor}{m}{OLD:#1}`,
    String.raw`\newrobustcmd{\ChangeMarkerMinor}[1]{OLD:#1}`,
    String.raw`\csdef{ChangeMarkerMinor}{OLD:#1}`,
  ]) {
    const mainTex = String.raw`\documentclass{article}
${definition}
\begin{document}Revised text.\end{document}`;
    const result = applyChangeMarkup({
      mainTex,
      changes: [record(mainTex, "Revised", { sentence: "Revised text." })],
      overrides: new Map(),
      colorMode: "two",
    });
    assert.equal(result.summary.macroNames.minor, "ChangeMarkerMinor2", definition);
    assert.match(result.mainTex, /\\csname ChangeMarkerMinor2\\endcsname\{Revised\}/u);
  }
});

test("invalid override identifiers and categories are rejected", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}Revised.\end{document}`;
  const changes = [record(mainTex, "Revised", { sentence: "Revised." })];
  for (const overrides of [
    new Map([["change-9999", "minor"]]),
    new Map([["change-0001", "surprise"]]),
  ]) {
    assert.throws(
      () => applyChangeMarkup({ mainTex, changes, overrides, colorMode: "two" }),
      (error) => error?.code === "invalid_change_override",
    );
  }
});

test("overlapping ranges coalesce with substantial color taking precedence", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}A revised phrase remains.\end{document}`;
  const changes = [
    record(mainTex, "revised phrase", {
      id: "change-0001",
      sentence: "A revised phrase remains.",
    }),
    record(mainTex, "phrase remains", {
      id: "change-0002",
      category: "substantial",
      sentence: "A revised phrase remains.",
    }),
  ];
  const result = applyChangeMarkup({
    mainTex,
    changes,
    overrides: new Map(),
    colorMode: "two",
  });

  assert.equal((result.mainTex.match(/\\ChangeMarkerSubstantial\{/gu) ?? []).length, 1);
  assert.doesNotMatch(result.mainTex, /\\ChangeMarkerMinor\{A revised/u);
  assert.match(
    result.mainTex,
    /\\ChangeMarkerSubstantial\{A revised phrase remains\.\}/u,
  );
});

test("a safe substantial range may contain complete math spans", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}Value $x+1$ and \(y\) remain.\end{document}`;
  const sentence = String.raw`Value $x+1$ and \(y\) remain.`;
  const result = applyChangeMarkup({
    mainTex,
    changes: [
      record(mainTex, sentence, {
        category: "substantial",
        sentence,
      }),
    ],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.match(
    result.mainTex,
    /\\ChangeMarkerSubstantial\{Value \$x\+1\$ and \\\(y\\\) remain\.\}/u,
  );
  assert.equal(result.summary.unsafeUnmarked, 0);
});

test("ranges spanning alignment tabs are skipped to preserve table cells", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}\begin{tabular}{ll}Existing & Added text.\\\end{tabular}\end{document}`;
  const sentence = "Existing & Added text.";
  const result = applyChangeMarkup({
    mainTex,
    changes: [
      record(mainTex, sentence, {
        category: "substantial",
        sentence,
      }),
    ],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.equal(result.mainTex, mainTex);
  assert.equal(result.summary.unsafeUnmarked, 1);
  assert.equal(result.warnings[0].code, "unsafe_change_range");
});

test("ranges spanning table row terminators are skipped", () => {
  const separators = [
    String.raw`\\`,
    String.raw`\tabularnewline`,
    String.raw`\cr`,
    String.raw`\crcr`,
  ];
  for (const separator of separators) {
    const sentence = `First row. ${separator} Second row.`;
    const mainTex = String.raw`\documentclass{article}\begin{document}\begin{tabular}{l}${sentence}\end{tabular}\end{document}`;
    const result = applyChangeMarkup({
      mainTex,
      changes: [
        record(mainTex, sentence, {
          category: "substantial",
          sentence,
        }),
      ],
      overrides: new Map(),
      colorMode: "two",
    });

    assert.equal(result.mainTex, mainTex);
    assert.equal(result.summary.unsafeUnmarked, 1);
    assert.equal(result.warnings[0].code, "unsafe_change_range");
  }
});

test("escaped ampersands remain markable prose", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}Research \& Design changed.\end{document}`;
  const sentence = String.raw`Research \& Design changed.`;
  const result = applyChangeMarkup({
    mainTex,
    changes: [
      record(mainTex, sentence, {
        category: "substantial",
        sentence,
      }),
    ],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.match(
    result.mainTex,
    /\\ChangeMarkerSubstantial\{Research \\& Design changed\.\}/u,
  );
  assert.equal(result.summary.unsafeUnmarked, 0);
});

test("unsafe comments, literals, braces, controls, math delimiters, surrogates, paragraphs, and environments are skipped", () => {
  const fixtures = [
    {
      source: String.raw`\documentclass{article}\begin{document}% hidden
Visible.\end{document}`,
      range(source) {
        return { start: source.indexOf("%"), end: source.indexOf("Visible") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}Visible%${"   "}
Next.\end{document}`,
      range(source) {
        const comment = source.indexOf("%") + 1;
        return { start: comment, end: source.indexOf("Next") + 4 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}Visible% note
Changed.\end{document}`,
      range(source) {
        return { start: source.indexOf("\n"), end: source.indexOf("Changed") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}\iffalse hidden\else Visible % note
Changed.\fi\end{document}`,
      range(source) {
        return { start: source.indexOf("%") + 1, end: source.indexOf("Changed") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}\begin{verbatim}raw text\end{verbatim}\end{document}`,
      range(source) {
        return { start: source.indexOf("raw"), end: source.indexOf("text") + 4 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}\begin{verbatim}   \end{verbatim}\end{document}`,
      range(source) {
        const spaces = source.indexOf("   ");
        return { start: spaces, end: spaces + 3 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}\emph{changed}\end{document}`,
      range(source) {
        return { start: source.indexOf("changed"), end: source.indexOf("changed") + 8 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}\textbf{changed}\end{document}`,
      range(source) {
        return { start: source.indexOf("textbf") + 2, end: source.indexOf("changed") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}$$x$$\end{document}`,
      range(source) {
        const math = source.indexOf("$$");
        return { start: math + 1, end: math + 3 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}Value $x+1$ remains.\end{document}`,
      range(source) {
        return { start: source.indexOf("Value"), end: source.indexOf("x") + 1 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}Value $x+1$ remains.\end{document}`,
      range(source) {
        return { start: source.indexOf("x"), end: source.indexOf("remains") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}Value \(x+1\) remains.\end{document}`,
      range(source) {
        return { start: source.indexOf("Value"), end: source.indexOf("x") + 1 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}Value \[x+1\] remains.\end{document}`,
      range(source) {
        return { start: source.indexOf("x"), end: source.indexOf("remains") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}😀 changed.\end{document}`,
      range(source) {
        const emoji = source.indexOf("😀");
        return { start: emoji + 1, end: source.indexOf("changed") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}First.

Second.\end{document}`,
      range(source) {
        return { start: source.indexOf("First"), end: source.indexOf("Second") + 7 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}Before \begin{quote}inside\end{quote} after.\end{document}`,
      range(source) {
        return { start: source.indexOf("Before"), end: source.indexOf("after") + 5 };
      },
    },
    {
      source: String.raw`\documentclass{article}\begin{document}\begin{quote}inside\end{quote}\end{document}`,
      range(source) {
        const environmentName = source.indexOf("quote");
        return { start: environmentName + 1, end: environmentName + 4 };
      },
    },
  ];

  for (const [index, fixture] of fixtures.entries()) {
    const unsafe = fixture.range(fixture.source);
    const change = {
      id: `change-${String(index + 1).padStart(4, "0")}`,
      autoCategory: "minor",
      category: "minor",
      phraseRange: unsafe,
      sentenceRange: unsafe,
    };
    const result = applyChangeMarkup({
      mainTex: fixture.source,
      changes: [change],
      overrides: new Map(),
      colorMode: "two",
    });
    assert.equal(result.mainTex, fixture.source, `fixture ${index}`);
    assert.equal(result.summary.unsafeUnmarked, 1, `fixture ${index}`);
    assert.equal(result.warnings[0].code, "unsafe_change_range", `fixture ${index}`);
    assert.equal(result.warnings[0].changeId, change.id, `fixture ${index}`);
    assert.doesNotMatch(JSON.stringify(result.warnings), /overleaf\.com|raw text/iu);
  }
});

test("multiple safe ranges are wrapped without shifting later source offsets", () => {
  const mainTex = String.raw`\documentclass{article}\begin{document}First revised. Second revised.\end{document}`;
  const result = applyChangeMarkup({
    mainTex,
    changes: [
      record(mainTex, "First", { id: "change-0001", sentence: "First revised." }),
      record(mainTex, "Second", { id: "change-0002", sentence: "Second revised." }),
    ],
    overrides: new Map(),
    colorMode: "two",
  });

  assert.match(
    result.mainTex,
    /\\ChangeMarkerMinor\{First\} revised\. \\ChangeMarkerMinor\{Second\} revised\./u,
  );
});

test("marked main.tex accepts the exact code-unit limit and rejects one more", () => {
  const base = String.raw`\documentclass{article}\begin{document}Changed.\end{document}`;
  const baseChange = record(base, "Changed", { sentence: "Changed." });
  const baseline = applyChangeMarkup({
    mainTex: base,
    changes: [baseChange],
    overrides: new Map(),
    colorMode: "two",
  });
  const overhead = baseline.mainTex.length - base.length;
  const paddingLength = CHANGE_LIMITS.markedMainTexCodeUnits - overhead - base.length;
  const atLimit = `${base}${"x".repeat(paddingLength)}`;
  const result = applyChangeMarkup({
    mainTex: atLimit,
    changes: [baseChange],
    overrides: new Map(),
    colorMode: "two",
  });
  assert.equal(result.mainTex.length, CHANGE_LIMITS.markedMainTexCodeUnits);

  assert.throws(
    () =>
      applyChangeMarkup({
        mainTex: `${atLimit}x`,
        changes: [baseChange],
        overrides: new Map(),
        colorMode: "two",
      }),
    (error) => error?.code === "marked_main_tex_limit",
  );
});
