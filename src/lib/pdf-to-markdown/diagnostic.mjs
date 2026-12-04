const DIAGNOSTIC_MESSAGES = Object.freeze({
  empty_pdf: "Choose a PDF file that is not empty.",
  pdf_size_limit: "This PDF is larger than the 50 MiB limit. Choose a smaller file.",
  invalid_pdf: "This file does not appear to be a PDF. Choose a valid PDF file.",
  malformed_pdf: "This PDF could not be read. Try exporting it again and retry.",
  password_pdf: "Password-protected PDFs are not supported. Remove the password and try again.",
  pdf_page_limit: "This PDF has more than 500 pages. Choose a shorter document.",
  pdf_item_limit: "This PDF contains too much selectable text to convert safely.",
  pdf_text_limit: "This PDF contains too much selectable text to convert safely.",
  markdown_limit: "The converted Markdown is too large to edit safely in this browser.",
  no_extractable_text: "No selectable text was found. This version does not OCR scanned PDFs.",
  pdf_count_limit: "Choose no more than 20 PDFs at a time.",
  pdf_batch_size_limit: "The selected PDFs are larger than the 250 MiB batch limit.",
  batch_markdown_limit: "The converted Markdown files exceed the batch output limit.",
  conversion_failed: "This PDF could not be converted.",
});

export function pdfToMarkdownMessage(code) {
  return DIAGNOSTIC_MESSAGES[code] ?? DIAGNOSTIC_MESSAGES.conversion_failed;
}

export class PdfToMarkdownError extends Error {
  constructor(code) {
    if (!Object.hasOwn(DIAGNOSTIC_MESSAGES, code)) {
      throw new TypeError("Unknown PDF to Markdown diagnostic code");
    }

    super(pdfToMarkdownMessage(code));
    Object.defineProperty(this, "name", {
      configurable: true,
      value: "PdfToMarkdownError",
    });
    this.code = code;
  }
}
