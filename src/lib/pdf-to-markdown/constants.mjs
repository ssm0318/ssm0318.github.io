export const PDF_TO_MARKDOWN_LIMITS = Object.freeze({
  inputBytes: 52_428_800,
  signatureBytes: 1_024,
  pages: 500,
  textItems: 50_000,
  sourceTextCodeUnits: 20_000_000,
  markdownCodeUnits: 10_000_000,
  batchFiles: 20,
  batchBytes: 262_144_000,
  batchMarkdownCodeUnits: 50_000_000,
});
