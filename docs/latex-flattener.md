# LaTeX project flattener

The `/tools/` LaTeX Project Flattener turns a public Overleaf project or a
local source ZIP into an editable project ZIP. It preserves the original
logical paths instead of inlining chapters or merging bibliographies.

```text
My-paper.zip
└── My-paper/
    ├── main.tex
    ├── sections/
    │   └── methods.tex
    ├── references/
    │   └── local.bib
    ├── figures/
    │   └── result.pdf
    └── styles/
        └── paper.sty
```

The optional output title names both the ZIP and its one top-level folder.
When left blank, the source ZIP/project name is used. This is the default
format for bringing a project back into Overleaf and revising its individual
`.tex` and `.bib` files.

To compare an Original and Revised project and color accepted revised text,
use the [LaTeX Change Marker](./latex-change-marker.md) at
`/tools/change-marker/`. Its compact marked manuscript is a separate,
comparison-focused output.

## Supported inputs

### Public Overleaf view link

Paste an anonymous link shaped like:

```text
https://www.overleaf.com/read/<public-token>#<access-hash>
```

For these links, the browser posts the link to the configured relay and
receives the public source ZIP. Archive inspection and output packaging then
happen in the browser.

For an edit link, a project URL, or a `/project/<id>/share#<token>` invitation,
use **Open in Overleaf (new tab)**. Sign in or accept the invitation there if
needed, choose **File → Download as source (.zip)**, and upload the ZIP. The
Flattener and Change Marker do not send these links, tokens, or your signed-in
Overleaf session to the relay.

If the relay is unavailable, download the project source ZIP from Overleaf and
use the upload route instead.

### Local source ZIP

Choose or drop a `.zip` file. The source is read by the browser worker and is
not sent to the relay or another service. This route also works for local LaTeX
projects.

## Output behavior

The processor selects a root document from Overleaf's configured hint, a
top-level `main.tex`, or a detected standalone document. If there are several
plausible roots, it asks which one should be compiled. The selected root is
reported in the result; it does **not** cause other `.tex` files to be removed.

With **Keep all project files** (the default), every safe file in the source
archive stays in the output at the same relative path, including independent
drafts, bibliography files, styles, figures, data, and fonts. This is the
best option when the result needs to compile immediately in Overleaf.

**TeX and BibTeX files only** keeps `.tex`, `.ltx`, and `.bib` files while
leaving out other assets. It is useful for a small editable source-only bundle,
but it can require adding styles, figures, or generated data back before the
project compiles.

## Privacy model

- The tool route disables the site's analytics integration.
- Project links are posted to the relay and never placed in the page URL.
- The page does not write project data or recent-project history to cookies,
  local storage, session storage, IndexedDB, or a service-worker cache.
- Browser state and generated object URLs are discarded on reset or page
  close.
- The relay uses no application storage or analytics binding and sends
  `Cache-Control: no-store` on successful and error responses.
- For public-link import, the link and ZIP necessarily transit Overleaf and
  the relay. For local ZIP upload, project bytes remain in the browser.

## Safety limits

The browser rejects archives that exceed these boundaries:

- 100 MiB compressed input;
- 250 MiB declared or extracted uncompressed content;
- 200:1 per-entry or aggregate expansion ratio; or
- 2,500 archive entries.

Absolute/traversal paths, encrypted files, symbolic links, special devices,
and duplicate normalized paths are rejected. The browser processes archives in
memory and never extracts them onto the host filesystem.

## Development and verification

Use Node.js 22.13 or newer. From the repository root:

```sh
npm ci
npm run test:latex-flattener
npm run test:latex-flattener-page
```

For relay development and deployment, see
[`workers/overleaf-relay/README.md`](../workers/overleaf-relay/README.md).

## Troubleshooting

- **Link import is disabled:** build the site with
  `PUBLIC_OVERLEAF_RELAY_URL`, or use local ZIP upload.
- **The relay rejects the browser origin:** add the site's exact origin to
  `ALLOWED_ORIGINS` and redeploy the Worker.
- **Overleaf import fails:** confirm that the link is an anonymous `/read/`
  link with its `#` hash. If Overleaf or the relay is unavailable, use the
  source ZIP route.
- **Several roots are shown:** choose the document Overleaf should compile.
- **The text-only ZIP does not compile:** re-run with all project files, or
  add the missing support files to the extracted project folder.
