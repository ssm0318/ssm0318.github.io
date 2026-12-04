import { TRANSCRIPT_MIME_TYPES } from "./constants.mjs";

const XML_INVALID_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu;
const LETTER = Object.freeze({ width: 12_240, height: 15_840 });
const ONE_INCH = 1_440;

function safeText(value) {
  return String(value ?? "").replace(XML_INVALID_CONTROLS, "");
}

export async function renderTranscriptDocx(model, options = {}) {
  const loadDocx = options.loadDocx ?? (() => import("docx"));
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
  } = await loadDocx();
  const includeTimestamps = options.includeTimestamps ?? true;
  const turns = Array.isArray(model?.turns) ? model.turns : [];
  const children = [new Paragraph({
    style: "TranscriptTitle",
    children: [new TextRun(safeText(options.title ?? model?.title ?? "Cleaned Zoom Transcript"))],
  })];

  for (const turn of turns) {
    const speaker = safeText(turn?.speaker).trim() || "Transcript";
    const timestamp = safeText(turn?.startTime).trim();
    const statement = safeText(turn?.statement).trim();
    if (!statement) continue;
    const runs = [new TextRun({ text: speaker, bold: true })];
    if (includeTimestamps && timestamp) runs.push(new TextRun({ text: ` ${timestamp}`, color: "808080" }));
    children.push(new Paragraph({
      children: runs,
      keepNext: true,
      spacing: { line: 300 },
    }));
    children.push(new Paragraph({
      children: [new TextRun({ text: statement })],
      spacing: { after: 120, line: 300 },
    }));
  }

  const document = new Document({
    creator: "",
    lastModifiedBy: "",
    title: "",
    description: "",
    subject: "",
    keywords: "",
    styles: {
      default: {
        document: {
          run: { font: "Calibri", size: 22 },
          paragraph: { spacing: { line: 300 } },
        },
      },
      paragraphStyles: [{
        id: "TranscriptTitle",
        name: "Transcript Title",
        basedOn: "Normal",
        next: "Normal",
        run: { font: "Calibri", size: 32, color: "1F4E79", bold: true },
        paragraph: { spacing: { after: 240, line: 300 } },
      }],
    },
    sections: [{
      properties: {
        page: {
          size: LETTER,
          margin: { top: ONE_INCH, right: ONE_INCH, bottom: ONE_INCH, left: ONE_INCH },
        },
      },
      children,
    }],
  });
  const blob = await Packer.toBlob(document);
  return new Blob([blob], { type: TRANSCRIPT_MIME_TYPES.docx });
}
