import { PDF_TO_MARKDOWN_LIMITS } from "./constants.mjs";
import { PdfToMarkdownError } from "./diagnostic.mjs";
import { extractPdfDocument } from "./extractor.mjs";
import { formatPdfAsMarkdown } from "./formatter.mjs";
import { markdownFilename, validatePdfBlob } from "./validator.mjs";

async function loadBrowserPdfJs() {
  const { loadPdfJs } = await import("./browser-pdfjs.mjs");
  return loadPdfJs();
}

function abortError() {
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  Object.defineProperty(error, "name", { value: "AbortError" });
  return error;
}

function abortIfNeeded(signal) {
  if (signal?.aborted) throw abortError();
}

function isAbortError(error) {
  return error?.name === "AbortError";
}

function displayFilename(file) {
  try {
    return typeof file?.name === "string" ? file.name : "";
  } catch {
    return "";
  }
}

function safeSize(file) {
  try {
    const size = file?.size;
    return Number.isSafeInteger(size) && size >= 0 ? size : null;
  } catch {
    return null;
  }
}

function apiFor(options = {}) {
  return {
    validatePdfBlob: options.validatePdfBlob ?? validatePdfBlob,
    loadPdfJs: options.loadPdfJs ?? loadBrowserPdfJs,
    extractPdfDocument: options.extractPdfDocument ?? extractPdfDocument,
    formatPdfAsMarkdown: options.formatPdfAsMarkdown ?? formatPdfAsMarkdown,
    markdownFilename: options.markdownFilename ?? markdownFilename,
  };
}

function freezeSummary(summary) {
  return Object.freeze(summary && typeof summary === "object" ? { ...summary } : {});
}

function freezeWarnings(warnings) {
  const values = Array.isArray(warnings) ? warnings : [];
  return Object.freeze(values.map((warning) => (
    warning && typeof warning === "object" ? Object.freeze({ ...warning }) : warning
  )));
}

function failureFor(file, error) {
  const code = error instanceof PdfToMarkdownError ? error.code : "conversion_failed";
  return Object.freeze({
    filename: displayFilename(file),
    code,
  });
}

export function validatePdfBatch(files) {
  const values = Array.from(files ?? []);
  if (values.length > PDF_TO_MARKDOWN_LIMITS.batchFiles) {
    throw new PdfToMarkdownError("pdf_count_limit");
  }
  let bytes = 0;
  for (const file of values) {
    const size = safeSize(file);
    if (size === null) continue;
    if (size > PDF_TO_MARKDOWN_LIMITS.batchBytes - bytes) {
      throw new PdfToMarkdownError("pdf_batch_size_limit");
    }
    bytes += size;
  }
  return Object.freeze({ files: Object.freeze(values), bytes });
}

export async function convertPdfFile(file, options = {}) {
  const api = apiFor(options);
  const signal = options.signal;
  abortIfNeeded(signal);
  await api.validatePdfBlob(file);
  abortIfNeeded(signal);

  const buffer = await file?.arrayBuffer?.();
  abortIfNeeded(signal);
  if (!(buffer instanceof ArrayBuffer)) {
    throw new TypeError("PDF bytes must be an ArrayBuffer");
  }

  const pdfjs = await api.loadPdfJs();
  abortIfNeeded(signal);
  if (typeof pdfjs?.getDocument !== "function") {
    throw new TypeError("PDF.js did not provide getDocument");
  }

  const model = await api.extractPdfDocument(new Uint8Array(buffer), {
    getDocument: pdfjs.getDocument,
    signal,
    onProgress: options.onPageProgress,
  });
  abortIfNeeded(signal);
  const result = api.formatPdfAsMarkdown(model);
  abortIfNeeded(signal);
  if (!result || typeof result.markdown !== "string") {
    throw new TypeError("Invalid Markdown result");
  }

  return Object.freeze({
    filename: api.markdownFilename(displayFilename(file)),
    sourceFilename: displayFilename(file),
    markdown: result.markdown,
    summary: freezeSummary(result.summary),
    warnings: freezeWarnings(result.warnings),
  });
}

export async function convertPdfBatch(files, options = {}) {
  const envelope = validatePdfBatch(files);
  const sourceFiles = envelope.files;
  const signal = options.signal;
  const progress = options.onProgress;
  const api = apiFor(options);
  let loaderPromise;
  const loadPdfJs = () => {
    if (!loaderPromise) loaderPromise = Promise.resolve().then(api.loadPdfJs);
    return loaderPromise;
  };
  const outputs = [];
  const fileResults = [];
  const failures = [];
  let markdownCodeUnits = 0;

  for (let index = 0; index < sourceFiles.length; index += 1) {
    abortIfNeeded(signal);
    const file = sourceFiles[index];
    const event = (extra = {}) => Object.freeze({
      index,
      total: sourceFiles.length,
      ...extra,
    });
    progress?.(event({ status: "processing" }));
    try {
      const record = await convertPdfFile(file, {
        ...options,
        loadPdfJs,
        onPageProgress(page, pageTotal) {
          abortIfNeeded(signal);
          progress?.(event({ status: "processing", page, pageTotal }));
          abortIfNeeded(signal);
        },
      });
      abortIfNeeded(signal);
      if (record.markdown.length
        > PDF_TO_MARKDOWN_LIMITS.batchMarkdownCodeUnits - markdownCodeUnits) {
        throw new PdfToMarkdownError("batch_markdown_limit");
      }
      markdownCodeUnits += record.markdown.length;
      outputs.push(record);
      fileResults.push(record);
      progress?.(event({ status: "completed" }));
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw abortError();
      const failure = failureFor(file, error);
      failures.push(failure);
      fileResults.push(failure);
      progress?.(event({ status: "failed" }));
    }
  }

  return Object.freeze({
    files: Object.freeze(fileResults),
    outputs: Object.freeze(outputs),
    failures: Object.freeze(failures),
  });
}
