const OUTPUT_EXTENSION = /\.(?:txt|vtt)$/iu;
const UNSAFE_FILENAME = /[\\/\u0000-\u001F\u007F]+/gu;

function outputExtension(format) {
  return format === "docx" ? "docx" : "txt";
}

export function renderTranscriptText(model, options = {}) {
  const includeTimestamps = options.includeTimestamps ?? true;
  const turns = Array.isArray(model?.turns) ? model.turns : [];
  const lines = [];

  for (const turn of turns) {
    const statement = String(turn?.statement ?? "").trim();
    if (!statement) continue;
    const speaker = String(turn?.speaker ?? "Transcript").trim() || "Transcript";
    const timestamp = String(turn?.startTime ?? "").trim();
    lines.push(`${speaker}${includeTimestamps && timestamp ? ` ${timestamp}` : ""}\n${statement}`);
  }

  return `${lines.join("\n\n")}\n`;
}

export function safeOutputBase(filename) {
  const cleaned = String(filename ?? "")
    .replace(UNSAFE_FILENAME, " ")
    .trim()
    .replace(OUTPUT_EXTENSION, "")
    .replace(/\s+\.\s*/gu, " ")
    .replace(/[. ]+$/gu, "")
    .trim();
  return cleaned || "transcript";
}

export function allocateOutputNames(requests) {
  const used = new Map();
  return (Array.isArray(requests) ? requests : []).map((request) => {
    const base = `${safeOutputBase(request?.filename)}_cleaned`;
    const extension = outputExtension(request?.format);
    const canonical = `${base}.${extension}`.toLocaleLowerCase("en-US");
    const count = (used.get(canonical) ?? 0) + 1;
    used.set(canonical, count);
    return count === 1 ? `${base}.${extension}` : `${base}-${count}.${extension}`;
  });
}
