import { TRANSCRIPT_LIMITS } from "./constants.mjs";
import {
  createTranscriptCharacterBudget,
  decodeTranscriptBytes,
  TranscriptInputError,
  validateTranscriptFiles,
} from "./decode.mjs";
import { normalizeTurns } from "./normalize.mjs";
import { parsePlainText } from "./parse-text.mjs";
import { looksLikeVtt, parseVtt } from "./parse-vtt.mjs";
import { renderTranscriptDocx } from "./render-docx.mjs";
import { allocateOutputNames, renderTranscriptText, safeOutputBase } from "./render-text.mjs";

const TURN_LIMIT_WARNING = "Transcript turn limit reached; remaining content was ignored.";

export class TranscriptConversionError extends Error {
  constructor(code) {
    super(code === "turn_limit"
      ? "Transcript turns exceed the batch limit."
      : code === "no_usable_turns"
        ? "Transcript has no usable turns."
        : "Transcript conversion failed.");
    this.name = "TranscriptConversionError";
    this.code = code;
  }
}

function abortIfNeeded(signal) {
  if (signal?.aborted) {
    const error = new Error("Transcript conversion was cancelled.");
    error.name = "AbortError";
    throw error;
  }
}

function outputFormats(format) {
  if (format === "docx") return ["docx"];
  if (format === "both") return ["txt", "docx"];
  if (format === "txt") return ["txt"];
  if (format === undefined) return ["docx"];
  throw new TranscriptConversionError("format");
}

function dependencies(overrides) {
  return {
    readFile: async (file) => new Uint8Array(await file.arrayBuffer()),
    decode: decodeTranscriptBytes,
    looksLikeVtt,
    parseVtt,
    parsePlainText,
    normalize: normalizeTurns,
    renderText: renderTranscriptText,
    renderDocx: renderTranscriptDocx,
    allocateNames: allocateOutputNames,
    ...overrides,
  };
}

function hasTurnLimitWarning(warnings) {
  return warnings.some((warning) => warning === TURN_LIMIT_WARNING);
}

export async function convertTranscriptFile(file, options = {}, injectedDependencies = {}) {
  const api = dependencies(injectedDependencies);
  const formats = outputFormats(options.format);
  abortIfNeeded(options.signal ?? injectedDependencies.signal);
  validateTranscriptFiles([file]);
  const bytes = await api.readFile(file);
  abortIfNeeded(options.signal ?? injectedDependencies.signal);
  const decoded = api.decode(bytes, {
    filename: file?.name,
    characterBudget: options.characterBudget,
  });
  const parsed = api.looksLikeVtt(decoded.text)
    ? api.parseVtt(decoded.text, { remainingTurns: options.remainingTurns })
    : api.parsePlainText(decoded.text, { remainingTurns: options.remainingTurns });
  if (hasTurnLimitWarning(parsed.warnings ?? [])) throw new TranscriptConversionError("turn_limit");
  if (!Array.isArray(parsed.turns) || parsed.turns.length === 0) {
    throw new TranscriptConversionError("no_usable_turns");
  }
  const normalized = api.normalize(parsed.turns, {
    filename: file?.name,
    replaceParticipantNames: options.replaceParticipantNames ?? options.anonymize,
    mergeConsecutive: options.mergeConsecutive ?? options.merge,
    preservedNames: options.preservedNames,
  });
  const model = Object.freeze({
    turns: normalized.turns,
    title: options.title ?? safeOutputBase(file?.name),
  });
  const text = api.renderText(model, { includeTimestamps: options.includeTimestamps });
  const requests = formats.map((format) => ({ filename: file?.name, format }));
  const filenames = api.allocateNames(requests);
  const outputs = [];
  for (let index = 0; index < formats.length; index += 1) {
    abortIfNeeded(options.signal ?? injectedDependencies.signal);
    const format = formats[index];
    const blob = format === "docx"
      ? await api.renderDocx(model, { includeTimestamps: options.includeTimestamps, loadDocx: injectedDependencies.loadDocx })
      : new Blob([text], { type: "text/plain;charset=utf-8" });
    outputs.push(Object.freeze({ filename: filenames[index], blob, format }));
  }
  return Object.freeze({
    filename: String(file?.name ?? ""),
    outputs: Object.freeze(outputs),
    warnings: Object.freeze([...(decoded.warnings ?? []), ...(parsed.warnings ?? []), ...(normalized.warnings ?? [])]),
    parsedTurns: parsed.turns.length,
    preview: text.slice(0, 4_000),
  });
}

function validateBatchEnvelope(files) {
  if (!Array.isArray(files)) throw new TranscriptInputError("invalid_files");
  if (files.length > TRANSCRIPT_LIMITS.files) throw new TranscriptInputError("file_count_limit");
  let bytes = 0;
  for (const candidate of files) {
    if (!Number.isSafeInteger(candidate?.size) || candidate.size < 0) continue;
    bytes += candidate.size;
    if (bytes > TRANSCRIPT_LIMITS.batchBytes) throw new TranscriptInputError("batch_size_limit");
  }
}

function failureFor(file, error) {
  const safeInputCodes = new Set([
    "invalid_file", "unsupported_extension", "file_size_limit", "empty_content",
    "binary_content", "character_limit", "batch_character_limit",
  ]);
  const safeConversionCodes = new Set(["no_usable_turns", "turn_limit"]);
  const safe = (error instanceof TranscriptInputError && safeInputCodes.has(error.code))
    || (error instanceof TranscriptConversionError && safeConversionCodes.has(error.code));
  return Object.freeze({
    filename: String(file?.name ?? ""),
    code: safe ? error.code : "conversion_failed",
    message: safe ? error.message : "Transcript conversion failed.",
  });
}

function resolveOutputCollisions(outputs) {
  const used = new Set();
  return outputs.map((output) => {
    let filename = output.filename;
    const match = /^(.*)(\.[^.]+)$/u.exec(output.filename);
    const base = match?.[1] ?? output.filename;
    const extension = match?.[2] ?? "";
    let suffix = 2;
    while (used.has(filename.toLocaleLowerCase("en-US"))) {
      filename = `${base}-${suffix}${extension}`;
      suffix += 1;
    }
    used.add(filename.toLocaleLowerCase("en-US"));
    return filename === output.filename ? output : Object.freeze({ ...output, filename });
  });
}

export async function convertTranscriptBatch(files, options = {}, injectedDependencies = {}) {
  validateBatchEnvelope(files);
  const sourceFiles = files;
  const api = dependencies(injectedDependencies);
  const signal = options.signal ?? injectedDependencies.signal;
  const progress = injectedDependencies.onProgress ?? options.onProgress;
  const requestedTurnLimit = options.maxTurns ?? TRANSCRIPT_LIMITS.turns;
  const turnLimit = Number.isSafeInteger(requestedTurnLimit) && requestedTurnLimit >= 0
    ? Math.min(requestedTurnLimit, TRANSCRIPT_LIMITS.turns)
    : TRANSCRIPT_LIMITS.turns;
  const characterBudget = options.characterBudget ?? createTranscriptCharacterBudget();
  const outputs = [];
  const fileResults = [];
  const warnings = [];
  const failures = [];
  let turns = 0;

  for (let index = 0; index < sourceFiles.length; index += 1) {
    const file = sourceFiles[index];
    const filename = typeof file?.name === "string" ? file.name : "";
    abortIfNeeded(signal);
    progress?.({ index, total: sourceFiles.length, filename, status: "processing" });
    try {
      const result = await convertTranscriptFile(file, {
        ...options,
        signal,
        characterBudget,
        remainingTurns: turnLimit - turns,
      }, api);
      turns += result.parsedTurns;
      outputs.push(...result.outputs);
      warnings.push(...result.warnings.map((warning) => Object.freeze({ filename: result.filename, warning })));
      fileResults.push(Object.freeze({ filename: result.filename, outputs: result.outputs, warnings: result.warnings, parsedTurns: result.parsedTurns, preview: result.preview, failure: null }));
      progress?.({ index, total: sourceFiles.length, filename, status: "completed" });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      const failure = failureFor(file, error);
      failures.push(failure);
      fileResults.push(Object.freeze({ filename: failure.filename, outputs: Object.freeze([]), warnings: Object.freeze([]), failure }));
      progress?.({ index, total: sourceFiles.length, filename, status: "failed" });
    }
  }

  const namedOutputs = Object.freeze(resolveOutputCollisions(outputs));
  let outputOffset = 0;
  const namedFiles = Object.freeze(fileResults.map((entry) => {
    if (entry.failure) return entry;
    const namedFileOutputs = Object.freeze(namedOutputs.slice(outputOffset, outputOffset + entry.outputs.length));
    outputOffset += entry.outputs.length;
    return Object.freeze({ ...entry, outputs: namedFileOutputs });
  }));
  return Object.freeze({
    outputs: namedOutputs,
    files: namedFiles,
    warnings: Object.freeze(warnings),
    failures: Object.freeze(failures),
  });
}
