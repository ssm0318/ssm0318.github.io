# PDF to Markdown

The browser tool at `/tools/pdf-to-markdown/` converts selectable text from one or more PDFs into separate editable Markdown files. Processing stays in the open browser tab: PDFs, filenames, extracted text, Markdown, and ZIP contents are not uploaded, stored, or sent to analytics.

## Use the tool

Choose up to 20 PDFs in one picker action or drop them together onto the labeled target. Conversion starts automatically and processes files sequentially in upload order. A PDF that cannot be converted is listed as a partial failure without stopping later files; if at least one file succeeds, its Markdown remains available.

Use the **Markdown file** selector to review each successful file's summary, notes, and editable output. Edits persist when switching between results. **Copy selected Markdown** copies only the currently selected file and includes its latest edits.

**Download .md** downloads one successful result directly. For two or more successful results, **Download ZIP** creates `pdfs-to-markdown.zip`. Both download modes use the latest edits from every result.

The converter infers ordinary one- and two-column reading order, headings, paragraphs, ordered and unordered lists, conservative simple tables, cross-page paragraphs, and repeated running headers, footers, and page numbers. These structures are reconstructed from positioned text and may need correction.

## Limits

- Batch size: 20 PDFs and 250 MiB (262,144,000 bytes) total selected input.
- Per-file input size: 50 MiB (52,428,800 bytes).
- Per-file page count: 500 pages.
- Accepted positioned text: 50,000 items.
- Normalized source text: 20,000,000 UTF-16 code units.
- Per-file generated Markdown: 10,000,000 UTF-16 code units.
- Retained Markdown across the batch: 50,000,000 UTF-16 code units.

The PDF signature must occur within the first 1,024 bytes. Each file is validated before PDF.js processes it; the reader is first loaded after the first valid PDF passes validation.

## Current exclusions

The tool does not perform OCR, extract images, accept passwords, reconstruct equations, or guarantee complex table and free-form layout recovery. A scanned-only PDF therefore needs OCR before conversion. Review equations, non-Latin and right-to-left text, tables, footnotes, and complex layouts carefully before using the result.
