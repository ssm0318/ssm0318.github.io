# LaTeX Change Marker

The `/tools/change-marker/` page compares an Original and a Revised LaTeX
project and downloads a marked copy of the Revised project. New or changed
wording is colored in `main.tex`. Text that exists only in Original is not
copied, struck through, or represented by a deletion marker.

The comparison runs in the browser and does not require an AI service. Before
comparing, the tool normalizes both projects with the same archive, root
detection, inclusion, bibliography, and attachment pipeline used by the
[LaTeX Project Flattener](./latex-flattener.md).

## Inputs

Original and Revised are independent. Each side accepts either:

- a view or share link that allows guest downloads:
  `https://www.overleaf.com/read/<public-token>#<access-hash>` or
  `https://www.overleaf.com/project/<project-id>/share#<share-token>`; or
- a local LaTeX source ZIP.

Link/link, link/ZIP, ZIP/link, and ZIP/ZIP comparisons use the same processing
path after the source ZIPs reach the browser. Choosing one input method clears
the other method on that side. If a link requires sign-in or invitation
acceptance, open it in Overleaf, download the source ZIP, and upload it on
that same side. The tool does not use your Overleaf account or accept invitations.

If either archive has several plausible root documents, the tool pauses and
asks for that side's root. Folder layouts and include trees may differ between
Original and Revised because each project is consolidated before comparison.

The attachment choice is shared by both sides. **Include referenced assets**
keeps reachable figures and support files. **Omit figures and media** uses the
flattener's visible placeholders and keeps required non-media support files.
Using one setting for both projects prevents the option itself from appearing
as a revision; the marked Revised output follows that setting.

## Review and classification

Only additions and replacements with a range in Revised become review
records. An Original-only deletion creates no record and no output markup.

A change starts as **Minor** only when all of these are true:

- it is within an aligned Original/Revised sentence;
- it changes no number, citation or reference, mathematics, or section
  heading;
- it changes no more than 12 visible words;
- changed tokens are no more than 35 percent of the longer sentence; and
- normalized token similarity is at least 0.65.

Minor marks normally cover the smallest safe changed phrase. A new sentence or
paragraph, a changed protected item, a larger edit, or a lower-similarity
rewrite starts as **Substantial** and normally marks the revised sentence.

These labels are deterministic editing aids, not a judgment about the
scholarly importance of a revision. Every review record can be changed to
**Minor**, **Substantial**, or **Do not mark**. The manual choice is final;
**Do not mark** leaves the revised text unchanged.

## Colors and generated LaTeX

Two-color mode uses blue `0057B8` for Minor and dark magenta `8A1C7C` for
Substantial. One-color mode renders both categories in blue while retaining
their reviewed categories in the result summary.

The generated source defines collision-safe `\ChangeMarkerMinor` and
`\ChangeMarkerSubstantial` commands with `xcolor`, then wraps accepted revised
ranges. If those names are already active, deterministic suffixed names are
used. The tool does not generate `latexdiff` commands, strike-throughs,
replacement boxes, or visible deleted text.

Highlighting is enabled by default. To render clean text, comment out the
generated `\def\ChangeMarkerHighlightsEnabled{} % Comment out this line for clean text.`
line in `main.tex`. Uncomment that same line to restore highlighted rendering;
the reviewed marker wrappers and categories remain in place either way.

Before insertion, each range is checked so it does not split a control
sequence, math delimiter, UTF-16 surrogate pair, structural brace, paragraph,
environment boundary, comment, or literal/verbatim region. An unsafe range is
left unmarked and reported as a warning rather than forced into the source.

## Output

The download name is based on the Revised project and ends in `-marked.zip`.
By default, the archive has this top-level layout:

```text
main.tex
references.bib
attachments/
```

- `main.tex` is the consolidated Revised document with accepted color marks.
- `references.bib` is the merged Revised bibliography.
- `attachments/` contains the reachable Revised attachments selected by the
  attachment mode and is present even when empty. Omit mode still keeps
  required non-media support files.

Original bibliography entries and attachments are not packaged. No additional
`.tex`, `.ltx`, or `.bib` files are included. If there are no markable revised
text changes, the tool reports that result instead of inventing a marked
download.

After comparison, **Keep the revised folder structure** is available when
the two root documents and inclusion layouts match and do not reuse one
source file in multiple places. It applies the same reviewed highlights
to the revised ZIP's original paths without comparing again. If a mark
cannot be placed back in exactly one source file, the tool exports the
flattened ZIP instead and explains why. The media choice still applies.

## Privacy

- Both tool routes disable the site's analytics integration.
- Public links are sent only in no-store POST bodies to the configured relay;
  they are never placed in the page URL.
- Local ZIP bytes remain in the browser. A public-link ZIP necessarily transits
  Overleaf and the relay before browser-local processing begins.
- Source, links, excerpts, review choices, and output are not written to
  cookies, local storage, session storage, IndexedDB, service-worker caches, or
  application analytics.
- Reset and page close discard retained project state and generated object
  URLs.

## Limits

The [flattener archive and source limits](./latex-flattener.md#safety-limits)
apply independently to Original and Revised. The comparison adds these bounds:

- 100,000 visible atoms per project;
- 2,000,000 alignment frontier operations per paragraph, sentence, or token
  stage;
- 2,000 reviewable changes;
- 320 Unicode code points per review excerpt; and
- 20,971,520 UTF-16 code units in marked `main.tex`.

The tool stops with a bounded error instead of falling back to an unbounded
comparison when a limit is reached.

## Static comparison limitations

The Change Marker is a static source transformer, not a TeX engine. It does not
expand arbitrary custom macros, execute conditionals or generated code, fetch
remote assets, compile a PDF, or decide whether the result is academically
significant. Dynamic source that the flattener cannot resolve may be retained
with a warning. Bibliography records and binary attachments are not compared
for review; the normalized Revised versions are packaged as-is.

Comments, generated source-trace comments, literal/verbatim content, command
names, and structural delimiters are excluded from visible prose comparison.
Citations, references, math, headings, and captions receive LaTeX-aware
handling, but malformed or unusually dynamic constructs can still produce an
unsafe-range warning and remain unmarked.

## Development and verification

Use Node.js 22.12 or newer. From the repository root:

```sh
npm ci
npm run test:latex-tools
PUBLIC_OVERLEAF_RELAY_URL=https://relay.example.test npm run build
node scripts/test-tools-pages.mjs
```

The integration fixtures are invented local projects. They exercise all four
input combinations and the complete archive-to-marked-ZIP path without using a
real public-project token or production manuscript.
