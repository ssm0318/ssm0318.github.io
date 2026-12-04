const encoder = new TextEncoder();

function ascii(value, label) {
  const text = String(value);
  if (/[^\x00-\x7f]/u.test(text)) {
    throw new TypeError(`${label} must contain only ASCII characters`);
  }
  return text;
}

function pdfNumber(value, label) {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  return String(value);
}

function escapePdfString(value) {
  return ascii(value, "PDF fixture text")
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)")
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n");
}

function contentStream(lines) {
  return lines.map((line) => {
    if (!line || typeof line !== "object") {
      throw new TypeError("PDF fixture lines must be objects");
    }

    const font = line.bold ? "F2" : "F1";
    const size = pdfNumber(line.size, "line.size");
    const x = pdfNumber(line.x, "line.x");
    const y = pdfNumber(line.y, "line.y");
    const text = escapePdfString(line.text);

    return `BT\n/${font} ${size} Tf\n1 0 0 1 ${x} ${y} Tm\n(${text}) Tj\nET\n`;
  }).join("");
}

/**
 * Build a deterministic, entirely in-memory ASCII PDF for real-parser tests.
 * Each page is an array of { text, x, y, size, bold } line descriptions.
 */
export function createPdfFixture(pages, {
  title = "",
  pageWidth = 612,
  pageHeight = 792,
} = {}) {
  if (!Array.isArray(pages) || pages.length === 0 || pages.some((page) => !Array.isArray(page))) {
    throw new TypeError("PDF fixture pages must be a non-empty array of line arrays");
  }
  pdfNumber(pageWidth, "pageWidth");
  pdfNumber(pageHeight, "pageHeight");
  if (pageWidth <= 0 || pageHeight <= 0) {
    throw new TypeError("PDF fixture page dimensions must be positive");
  }

  const objects = new Map();
  const pageIds = pages.map((_, index) => 5 + index * 2);
  const infoId = 5 + pages.length * 2;

  objects.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objects.set(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  objects.set(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  objects.set(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");

  pages.forEach((lines, index) => {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const stream = contentStream(lines);
    const streamLength = encoder.encode(stream).byteLength;

    objects.set(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objects.set(contentId, `<< /Length ${streamLength} >>\nstream\n${stream}endstream`);
  });

  objects.set(infoId, `<< /Title (${escapePdfString(title)}) >>`);

  let pdf = "%PDF-1.7\n";
  const offsets = [0];
  for (let id = 1; id <= infoId; id += 1) {
    offsets[id] = encoder.encode(pdf).byteLength;
    pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n`;
  }

  const xrefOffset = encoder.encode(pdf).byteLength;
  pdf += `xref\n0 ${infoId + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let id = 1; id <= infoId; id += 1) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;

  return encoder.encode(pdf);
}
