import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";

import {
  findIgnoredLatexRanges,
  maskIgnoredLatexRanges,
  scanLatex,
} from "../../src/lib/latex-flattener/tex-scanner.mjs";

function commandShape(tokens) {
  return tokens.map(({ name, required, optional }) => ({
    name,
    required,
    optional,
  }));
}

test("ignores line comments while preserving escaped percent signs", () => {
  const tokens = scanLatex(String.raw`text \% ok % \input{ignored}
\input{sections/{nested}} \begin{verbatim}\input{raw}\end{verbatim}`);

  assert.deepEqual(tokens.map(({ name, required }) => [name, required]), [
    ["input", ["sections/{nested}"]],
  ]);
});

test("preserves UTF-16 source indexes while masking ignored ranges", () => {
  const text = `${"😀".repeat(20)} ${String.raw`% \input{ignored}
\input{kept}`}`;

  const [token] = scanLatex(text);
  const raw = String.raw`\input{kept}`;

  assert.equal(token.raw, raw);
  assert.equal(token.start, text.indexOf(raw));
  assert.equal(token.end, token.start + raw.length);
});

test("reports complete ignored intervals including unchanged whitespace", () => {
  const source = String.raw`Visible%${"   "}
Next
\begin{verbatim}   \end{verbatim}`;
  const ranges = findIgnoredLatexRanges(source);
  const commentStart = source.indexOf("%");
  const literalStart = source.indexOf(String.raw`\begin{verbatim}`);

  assert.deepEqual(ranges, [
    { start: commentStart, end: source.indexOf("\n") + 1 },
    { start: literalStart, end: source.length },
  ]);
  assert.equal(
    ranges.some(({ start, end }) => start < commentStart + 2 && end > commentStart + 2),
    true,
  );
});

test("orders active-else comments before the ignored closing conditional", () => {
  const source = String.raw`\iffalse hidden\else Visible % note
Changed.\fi`;
  const ranges = findIgnoredLatexRanges(source);

  assert.deepEqual(
    ranges.map(({ start }) => start),
    [source.indexOf(String.raw`\iffalse`), source.indexOf("%"), source.indexOf(String.raw`\fi`)],
  );
  assert.ok(ranges.every((range, index) => index === 0 || ranges[index - 1].end <= range.start));
});

test("ignores verb commands and literal environments", () => {
  const tokens = scanLatex(String.raw`
\verb|\input{from-verb}|
\verb*+\include{from-starred-verb}+
\begin{verbatim}
  \input{from-verbatim}
\end{verbatim}
\begin{lstlisting}[language=TeX]
  \subfile{from-listing}
\end{lstlisting}
\begin{minted}{tex}
  \import{from-minted/}{part}
\end{minted}
\include{kept}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "include", required: ["kept"], optional: [] },
  ]);
});

test("ignores standard literal environment name variants", () => {
  const environments = [
    "verbatim*",
    "lstlisting*",
    "Verbatim",
    "BVerbatim",
    "LVerbatim",
    "SaveVerbatim",
    "VerbatimOut",
    "comment",
  ];

  for (const [index, environment] of environments.entries()) {
    const tokens = scanLatex(String.raw`\begin{${environment}}
  \input{ignored-${index}}
\end{${environment}}
\include{kept-${index}}`);

    assert.deepEqual(
      commandShape(tokens),
      [
        {
          name: "include",
          required: [`kept-${index}`],
          optional: [],
        },
      ],
      environment,
    );
  }
});

test("matches literal environment names case-sensitively", () => {
  const tokens = scanLatex(String.raw`
\begin{VERBATIM}
  \input{active}
\end{VERBATIM}
\include{kept}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "begin", required: ["VERBATIM"], optional: [] },
    { name: "input", required: ["active"], optional: [] },
    { name: "include", required: ["kept"], optional: [] },
  ]);
});

test("recognizes a literal environment whose opener group follows a comment", () => {
  const tokens = scanLatex(String.raw`
\begin% opener comment
{verbatim}
  \input{ignored}
\end{verbatim}
\include{kept}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "include", required: ["kept"], optional: [] },
  ]);
});

test("finds only an unescaped comment-separated literal environment closer", () => {
  const tokens = scanLatex(String.raw`
\begin{verbatim}
\\end{verbatim}
\input{still-literal}
\end% closer comment with { braces }
  {verbatim}
\include{kept}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "include", required: ["kept"], optional: [] },
  ]);
});

test("ignores braces and dependency commands inside literal environment group comments", () => {
  const source = String.raw`\begin{verbatim% } \input{opener-leak}
}
\input{literal-body}
\end{verbatim% } \input{closer-leak}
}
\include{kept}`;

  const [token] = scanLatex(source);

  assert.deepEqual(commandShape([token]), [
    { name: "include", required: ["kept"], optional: [] },
  ]);
  assert.equal(token.raw, String.raw`\include{kept}`);
  assert.equal(token.start, source.lastIndexOf(token.raw));
});

test("searches malformed literal environment closers with near-linear work", () => {
  function escapeReads(repetitions) {
    const visible = String.raw`\input{visible}`;
    const source = `${String.raw`\begin{verbatim}`}\n${String.raw`\end{`.repeat(repetitions)}\n${String.raw`\end{verbatim}`}\n${visible}`;
    let reads = 0;
    const escaped = new Proxy(Object.create(null), {
      get(_target, property) {
        if (/^\d+$/.test(String(property))) reads += 1;
        return 0;
      },
    });

    const masked = maskIgnoredLatexRanges(source, escaped);
    assert.equal(masked.slice(-visible.length), visible);
    return reads;
  }

  const small = escapeReads(256);
  const large = escapeReads(512);

  assert.ok(
    large < small * 3,
    `expected near-linear work; 256 candidates took ${small} reads and 512 took ${large}`,
  );
});

test("resynchronizes after an unterminated literal environment closer candidate", () => {
  const tokens = scanLatex(String.raw`
\begin{verbatim}
\end{
still literal
\end{verbatim}
\input{visible}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "input", required: ["visible"], optional: [] },
  ]);
});

test("treats an astral verb delimiter as one Unicode code point", () => {
  const tokens = scanLatex(String.raw`
\verb😀text 🚀 \input{ignored}😀
\include{kept}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "include", required: ["kept"], optional: [] },
  ]);
});

test("ignores literal false blocks, including nested conditionals", () => {
  const tokens = scanLatex(String.raw`
\iffalse
  \input{outer-false}
  \iftrue
    \include{nested-false}
  \fi
\fi
\subfile{kept}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "subfile", required: ["kept"], optional: [] },
  ]);
});

test("scans the active else branch of a literal false conditional", () => {
  const tokens = scanLatex(String.raw`
\iffalse
  \input{false-branch}
\else
  \include{active-else}
\fi
\subfile{after}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "include", required: ["active-else"], optional: [] },
    { name: "subfile", required: ["after"], optional: [] },
  ]);
});

test("does not treat macro names beginning with if as primitive conditionals", () => {
  const tokens = scanLatex(String.raw`
\iffalse
  \ifthenelse{condition}{\input{false-one}}{\input{false-two}}
\fi
\include{after}
`);

  assert.deepEqual(commandShape(tokens), [
    { name: "include", required: ["after"], optional: [] },
  ]);
});

test("parses balanced required and optional groups in source order", () => {
  const text = String.raw`before
\documentclass[11pt]{article}
\includegraphics[width={0.5\textwidth}]{figures/{plot}}
\import{chapters/{part}/}{section}
\begin{document}
after`;

  const tokens = scanLatex(text);

  assert.deepEqual(commandShape(tokens), [
    { name: "documentclass", required: ["article"], optional: ["11pt"] },
    {
      name: "includegraphics",
      required: ["figures/{plot}"],
      optional: [String.raw`width={0.5\textwidth}`],
    },
    {
      name: "import",
      required: ["chapters/{part}/", "section"],
      optional: [],
    },
    { name: "begin", required: ["document"], optional: [] },
  ]);

  for (const token of tokens) {
    assert.equal(token.raw, text.slice(token.start, token.end));
  }
  assert.ok(tokens.every((token, index) => index === 0 || tokens[index - 1].end <= token.start));
});

test("removes comments from semantic argument values while preserving exact source ranges", () => {
  const raw = String.raw`\includegraphics[alt=dia% optional note
gram]{fig% required note
ure}`;
  const source = `prefix ${raw} suffix`;
  const [token] = scanLatex(source);

  assert.deepEqual(token, {
    name: "includegraphics",
    start: 7,
    end: 7 + raw.length,
    required: ["figure"],
    optional: ["alt=diagram"],
    raw,
  });
});

test("ends a token at its final required group", () => {
  const text = `${String.raw`\input{chapter}`}   \nnext`;
  const [token] = scanLatex(text);

  assert.equal(token.raw, String.raw`\input{chapter}`);
  assert.equal(token.end, String.raw`\input{chapter}`.length);
});

test("does not leak nested dependency tokens from an unterminated required group", () => {
  const tokens = scanLatex(String.raw`\input{outer \include{nested}`);

  assert.deepEqual(tokens, []);
});

test("does not leak nested tokens from a consumed argument when a later group is missing", () => {
  const tokens = scanLatex(String.raw`\import{\input{beta}}`);

  assert.deepEqual(tokens, []);
});

test("does not leak nested tokens from an optional group when the required group is missing", () => {
  const tokens = scanLatex(String.raw`\includegraphics[alt={\input{beta}}]`);

  assert.deepEqual(tokens, []);
});

test("returns the supported dependency commands and skips unknown controls", () => {
  const tokens = scanLatex(String.raw`
\input{one}
\include{two}
\includeonly{two,three}
\subfile{four}
\subimport{parts/}{five}
\bibliography{refs,more}
\addbibresource[location=local]{library.bib}
\bibliographystyle{plain}
\includepdf[pages=-]{appendix.pdf}
\usepackage[option]{local-package}
\RequirePackage{local-support}
\unknowncommand{ignored}
`);

  assert.deepEqual(
    tokens.map(({ name }) => name),
    [
      "input",
      "include",
      "includeonly",
      "subfile",
      "subimport",
      "bibliography",
      "addbibresource",
      "bibliographystyle",
      "includepdf",
      "usepackage",
      "RequirePackage",
    ],
  );
});

test("honors supported-command arity and exact source ranges", () => {
  const cases = [
    [String.raw`\input{one}`, "input", ["one"], []],
    [String.raw`\include{one}`, "include", ["one"], []],
    [String.raw`\includeonly{one,two}`, "includeonly", ["one,two"], []],
    [String.raw`\subfile{one}`, "subfile", ["one"], []],
    [String.raw`\import{parts/}{one}`, "import", ["parts/", "one"], []],
    [String.raw`\subimport{parts/}{one}`, "subimport", ["parts/", "one"], []],
    [String.raw`\bibliography{one,two}`, "bibliography", ["one,two"], []],
    [
      String.raw`\addbibresource[location=local]{one.bib}`,
      "addbibresource",
      ["one.bib"],
      ["location=local"],
    ],
    [String.raw`\bibliographystyle{plain}`, "bibliographystyle", ["plain"], []],
    [
      String.raw`\includegraphics[width=1cm]{one.pdf}`,
      "includegraphics",
      ["one.pdf"],
      ["width=1cm"],
    ],
    [String.raw`\includepdf[pages=1]{one.pdf}`, "includepdf", ["one.pdf"], ["pages=1"]],
    [String.raw`\documentclass[11pt]{article}`, "documentclass", ["article"], ["11pt"]],
    [String.raw`\usepackage[option]{local}`, "usepackage", ["local"], ["option"]],
    [String.raw`\RequirePackage{local}`, "RequirePackage", ["local"], []],
    [String.raw`\begin{document}`, "begin", ["document"], []],
  ];

  for (const [raw, name, required, optional] of cases) {
    const source = `prefix ${raw} suffix`;
    const [token] = scanLatex(source);
    assert.deepEqual(
      token,
      {
        name,
        start: 7,
        end: 7 + raw.length,
        required,
        optional,
        raw,
      },
      name,
    );
  }
});

test("scales near-linearly across long backslash runs", () => {
  function duration(backslashes) {
    const source = `${"\\".repeat(backslashes)}\n${String.raw`\input{kept}`}`;
    const start = performance.now();
    const tokens = scanLatex(source);
    const elapsed = performance.now() - start;
    assert.equal(tokens.at(-1)?.required[0], "kept");
    return elapsed;
  }

  duration(256);
  const small = Math.min(duration(4_096), duration(4_096));
  const large = Math.min(duration(16_384), duration(16_384));

  assert.ok(
    large < small * 8 + 10,
    `expected near-linear scaling; 4,096 took ${small.toFixed(1)} ms and 16,384 took ${large.toFixed(1)} ms`,
  );
});
