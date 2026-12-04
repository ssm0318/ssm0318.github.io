export const TRANSCRIPT_LIMITS = Object.freeze({
  files: 100,
  fileBytes: 10_485_760,
  batchBytes: 52_428_800,
  fileCodeUnits: 5_000_000,
  batchCodeUnits: 20_000_000,
  turns: 100_000,
});

export const TRANSCRIPT_MIME_TYPES = Object.freeze({
  text: "text/plain;charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
});

export const ACCEPTED_TRANSCRIPT_EXTENSIONS = Object.freeze([".txt", ".vtt"]);
