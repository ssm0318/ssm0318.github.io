import {
  ACCEPTED_TRANSCRIPT_EXTENSIONS,
  TRANSCRIPT_LIMITS,
} from "./constants.mjs";

const XML_INVALID_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu;

const ERROR_MESSAGES = Object.freeze({
  invalid_files: "Transcript files must be a list of files.",
  invalid_file: "Transcript file metadata is invalid.",
  unsupported_extension: "Transcript files must end in .txt or .vtt.",
  file_count_limit: "Too many transcript files were selected.",
  file_size_limit: "A transcript file exceeds the size limit.",
  batch_size_limit: "Transcript files exceed the batch size limit.",
  invalid_bytes: "Transcript bytes are invalid.",
  empty_content: "Transcript content is empty.",
  binary_content: "Transcript content appears to be binary.",
  character_limit: "Transcript content exceeds the character limit.",
  batch_character_limit: "Transcript files exceed the batch character limit.",
  invalid_character_budget: "Transcript character budget is invalid.",
});

export class TranscriptInputError extends Error {
  constructor(code) {
    super(ERROR_MESSAGES[code] ?? "Transcript input is invalid.");
    this.name = "TranscriptInputError";
    this.code = code;
  }
}

export function createTranscriptCharacterBudget(limit = TRANSCRIPT_LIMITS.batchCodeUnits) {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new TranscriptInputError("invalid_character_budget");
  }
  let remainingCodeUnits = Math.min(limit, TRANSCRIPT_LIMITS.batchCodeUnits);
  return Object.freeze({
    get remainingCodeUnits() {
      return remainingCodeUnits;
    },
    consume(codeUnits) {
      if (!Number.isSafeInteger(codeUnits) || codeUnits < 0 || codeUnits > remainingCodeUnits) {
        return false;
      }
      remainingCodeUnits -= codeUnits;
      return true;
    },
  });
}

function hasAcceptedExtension(filename) {
  const lower = filename.toLowerCase();
  return ACCEPTED_TRANSCRIPT_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

function validSize(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function validateTranscriptFiles(files) {
  if (!Array.isArray(files)) {
    throw new TranscriptInputError("invalid_files");
  }
  if (files.length > TRANSCRIPT_LIMITS.files) {
    throw new TranscriptInputError("file_count_limit");
  }

  let bytes = 0;
  for (const candidate of files) {
    const name = candidate?.name;
    const size = candidate?.size;
    if (typeof name !== "string" || !validSize(size)) {
      throw new TranscriptInputError("invalid_file");
    }
    if (!hasAcceptedExtension(name)) {
      throw new TranscriptInputError("unsupported_extension");
    }
    if (size > TRANSCRIPT_LIMITS.fileBytes) {
      throw new TranscriptInputError("file_size_limit");
    }
    bytes += size;
    if (bytes > TRANSCRIPT_LIMITS.batchBytes) {
      throw new TranscriptInputError("batch_size_limit");
    }
  }

  return Object.freeze({ files: files.length, bytes });
}

function isBinaryLooking(bytes) {
  if (bytes.length < 4) return false;
  let nulBytes = 0;
  let controls = 0;
  for (const byte of bytes) {
    if (byte === 0) nulBytes += 1;
    if (byte < 9 || (byte > 13 && byte < 32)) controls += 1;
  }
  return nulBytes / bytes.length >= 0.25 || controls / bytes.length >= 0.3;
}

function cleanDecodedText(text) {
  return text
    .replace(/^\uFEFF/u, "")
    .replace(XML_INVALID_CONTROLS, "");
}

export function decodeTranscriptBytes(bytes, options = {}) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TranscriptInputError("invalid_bytes");
  }
  if (bytes.length === 0) {
    throw new TranscriptInputError("empty_content");
  }
  if (bytes.length > TRANSCRIPT_LIMITS.fileBytes) {
    throw new TranscriptInputError("file_size_limit");
  }
  if (isBinaryLooking(bytes)) {
    throw new TranscriptInputError("binary_content");
  }

  let text;
  let encoding = "utf-8";
  const warnings = [];
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
    encoding = "windows-1252";
    warnings.push("Decoded as Windows-1252 because the file is not valid UTF-8.");
  }

  text = cleanDecodedText(text);
  if (text.length === 0 || !/\S/u.test(text)) {
    throw new TranscriptInputError("empty_content");
  }
  const requestedMaximum = options.maxCharacters ?? TRANSCRIPT_LIMITS.fileCodeUnits;
  if (!Number.isSafeInteger(requestedMaximum) || requestedMaximum < 0) {
    throw new TranscriptInputError("character_limit");
  }
  const maximum = Math.min(requestedMaximum, TRANSCRIPT_LIMITS.fileCodeUnits);
  if (text.length > maximum) throw new TranscriptInputError("character_limit");

  const budget = options.characterBudget;
  if (budget !== undefined) {
    if (!budget || !Number.isSafeInteger(budget.remainingCodeUnits) || budget.remainingCodeUnits < 0 || typeof budget.consume !== "function") {
      throw new TranscriptInputError("invalid_character_budget");
    }
    if (text.length > budget.remainingCodeUnits || !budget.consume(text.length)) {
      throw new TranscriptInputError("batch_character_limit");
    }
  }

  return Object.freeze({
    text,
    encoding,
    warnings: Object.freeze(warnings),
  });
}
