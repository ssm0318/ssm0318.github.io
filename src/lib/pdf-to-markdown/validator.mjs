import { PDF_TO_MARKDOWN_LIMITS } from "./constants.mjs";
import { PdfToMarkdownError } from "./diagnostic.mjs";

const PDF_SIGNATURE = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d);

function hasPdfSignature(bytes) {
  const lastStart = bytes.length - PDF_SIGNATURE.length;
  for (let start = 0; start <= lastStart; start += 1) {
    let matches = true;
    for (let offset = 0; offset < PDF_SIGNATURE.length; offset += 1) {
      if (bytes[start + offset] !== PDF_SIGNATURE[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return true;
    }
  }
  return false;
}

export async function validatePdfBlob(blob) {
  let size;
  try {
    size = blob?.size;
  } catch {
    throw new PdfToMarkdownError("invalid_pdf");
  }

  if (!Number.isSafeInteger(size) || size < 0) {
    throw new PdfToMarkdownError("invalid_pdf");
  }
  if (size === 0) {
    throw new PdfToMarkdownError("empty_pdf");
  }
  if (size > PDF_TO_MARKDOWN_LIMITS.inputBytes) {
    throw new PdfToMarkdownError("pdf_size_limit");
  }
  if (typeof Blob !== "function" || !(blob instanceof Blob) || typeof blob.slice !== "function") {
    throw new PdfToMarkdownError("invalid_pdf");
  }

  let bytes;
  try {
    const headerBlob = blob.slice(0, PDF_TO_MARKDOWN_LIMITS.signatureBytes);
    if (typeof headerBlob?.arrayBuffer !== "function") {
      throw new TypeError("Invalid Blob slice");
    }
    const headerBuffer = await headerBlob.arrayBuffer();
    if (!(headerBuffer instanceof ArrayBuffer)) {
      throw new TypeError("Invalid Blob bytes");
    }
    bytes = new Uint8Array(
      headerBuffer,
      0,
      Math.min(headerBuffer.byteLength, PDF_TO_MARKDOWN_LIMITS.signatureBytes),
    );
  } catch {
    throw new PdfToMarkdownError("invalid_pdf");
  }

  if (!hasPdfSignature(bytes)) {
    throw new PdfToMarkdownError("invalid_pdf");
  }

  return Object.freeze({ size });
}

export function markdownFilename(name) {
  const normalized = String(name ?? "")
    .trim()
    .replace(/\.pdf$/iu, "")
    .normalize("NFC");
  const safe = normalized
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const capped = Array.from(safe)
    .slice(0, 120)
    .join("")
    .replace(/-+$/u, "");

  return `${capped || "document"}.md`;
}
