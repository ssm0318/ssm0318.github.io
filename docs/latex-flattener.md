# LaTeX project flattener

The `/tools/` LaTeX Project Flattener turns an Overleaf project or a local
source ZIP into either one main TeX document with its supporting files or an
editable copy of the original folder tree.

```text
My-paper.zip
└── My-paper/
    ├── main.tex
    ├── references.bib
    └── attachments/
        ├── paper.sty
        └── result.pdf
```

The optional output title names both the ZIP and its one top-level folder.
When left blank, the source ZIP/project name is used. **Name the main `.tex`
file after the project title** optionally renames just the selected document.
When unchecked, the original filename is kept. In the editable layout a
conflicting name produces a warning and the original file is not overwritten.

To compare an Original and Revised project and color accepted revised text,
use the [LaTeX Change Marker](./latex-change-marker.md) at
`/tools/change-marker/`. Its compact marked manuscript is a separate,
comparison-focused output.

## Supported inputs

### Overleaf link

Paste an anonymous link shaped like:

```text
https://www.overleaf.com/read/<public-token>#<access-hash>
https://www.overleaf.com/project/<project-id>/share#<share-token>
```

For these links, the browser posts the link to the configured relay and
receives the source ZIP if Overleaf allows guest downloads. Archive inspection
and output packaging then happen in the browser.

For a link that requires sign-in or invitation acceptance, open it in
Overleaf and choose **File → Download as source (.zip)**, then upload the
ZIP. The tools do not accept invitations or use your signed-in Overleaf
session.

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
reported in the result.

With **Flatten to one .tex file** (the default), the tool recursively
expands resolvable includes from the selected document, merges its
bibliographies into `references.bib`, and collects referenced support files
and assets in `attachments/`. Independent drafts are not added to the
flattened output. Check the warnings for unresolved or dynamic references.

**Preserve editable files** keeps separate chapters, bibliographies,
independent drafts, styles, and other files at their original paths.

**Omit media files** is independent of the layout and keeps non-media support
such as styles and table data. Flattened output replaces recognized image and
PDF references with placeholders. Editable output does not rewrite the
original commands, so if the source references omitted media, restore those
files before compiling. The result lists omitted media paths.

## Privacy model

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
