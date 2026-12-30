import { createFileRemoveButton, focusAfterFileRemoval } from "../file-removal.mjs";
import { buildPdfBatchDownload } from "./archive.mjs";
import { convertPdfBatch } from "./converter.mjs";
import { PdfToMarkdownError, pdfToMarkdownMessage } from "./diagnostic.mjs";

const GENERIC_ERROR_MESSAGE = "The PDF could not be processed. Reset and try again.";
const ALL_FAILURE_MESSAGE = "No PDFs could be converted. Review the file list and try again.";
const COPY_FAILURE_MESSAGE = "Copy failed. Select the Markdown and copy it manually.";
const DOWNLOAD_FAILURE_MESSAGE = "Download could not be refreshed. Copy the Markdown instead.";
const DOWNLOAD_PENDING_MESSAGE = "Preparing download.";
const MARKDOWN_TYPE = "text/markdown;charset=utf-8";

export function createPdfRunLifecycle() {
  let generation = 0;
  let busy = false;

  return Object.freeze({
    begin() {
      if (busy) return null;
      generation += 1;
      busy = true;
      return generation;
    },
    cancel() {
      generation += 1;
      busy = false;
    },
    finish(run) {
      if (!busy || run !== generation) return false;
      busy = false;
      return true;
    },
    isCurrent(run) {
      return busy && run === generation;
    },
    get busy() {
      return busy;
    },
  });
}

export function createPdfDownloadLifecycle({
  createObjectURL = globalThis.URL?.createObjectURL?.bind(globalThis.URL),
  revokeObjectURL = globalThis.URL?.revokeObjectURL?.bind(globalThis.URL),
  BlobCtor = globalThis.Blob,
} = {}) {
  if (typeof createObjectURL !== "function"
    || typeof revokeObjectURL !== "function"
    || typeof BlobCtor !== "function") {
    throw new TypeError("Blob download APIs are required");
  }

  let url = null;
  const revoke = (value) => {
    try {
      revokeObjectURL(value);
    } catch {
      // Revocation is best-effort cleanup and must not replace the primary state.
    }
  };

  function replaceBlob(blob) {
    if (!blob || typeof blob !== "object") {
      throw new TypeError("A download Blob is required");
    }
    const nextUrl = createObjectURL(blob);
    if (typeof nextUrl !== "string" || !nextUrl) {
      throw new TypeError("A download URL could not be created");
    }
    const previousUrl = url;
    url = nextUrl;
    if (previousUrl) revoke(previousUrl);
    return nextUrl;
  }

  return Object.freeze({
    replace(markdown) {
      const blob = new BlobCtor([String(markdown ?? "")], { type: MARKDOWN_TYPE });
      return replaceBlob(blob);
    },
    replaceBlob,
    clear() {
      const previousUrl = url;
      url = null;
      if (previousUrl) revoke(previousUrl);
    },
    get url() {
      return url;
    },
  });
}

function query(root, selector) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Missing PDF to Markdown control: ${selector}`);
  return element;
}

function requireCallable(value, name) {
  if (typeof value !== "function") throw new TypeError(`${name} must be callable`);
  return value;
}

function numberText(value) {
  return Number.isFinite(value) && value >= 0 ? String(Math.trunc(value)) : "0";
}

function displayFilename(value) {
  try {
    const sourceFilename = value?.sourceFilename;
    if (typeof sourceFilename === "string") return sourceFilename;
    const filename = value?.filename;
    if (typeof filename === "string") return filename;
    const name = value?.name;
    if (typeof name === "string") return name;
  } catch {
    return "";
  }
  return "";
}

function resultSelectorLabels(records) {
  const labels = records.map((record) => displayFilename(record));
  const keys = labels.map((label) => label.toLocaleLowerCase("en-US"));
  const totals = new Map();
  for (const key of keys) totals.set(key, (totals.get(key) ?? 0) + 1);
  const used = new Set(keys.filter((key) => totals.get(key) === 1));
  const seen = new Map();
  return labels.map((label, index) => {
    const key = keys[index];
    const total = totals.get(key);
    if (total < 2) return label;
    const ordinal = (seen.get(key) ?? 0) + 1;
    seen.set(key, ordinal);
    let candidate = `${label} (${ordinal} of ${total})`;
    if (used.has(candidate.toLocaleLowerCase("en-US"))) {
      const fallback = `${label} (${ordinal} of ${total}, upload ${index + 1})`;
      candidate = fallback;
      let suffix = 2;
      while (used.has(candidate.toLocaleLowerCase("en-US"))) {
        candidate = `${fallback} ${suffix}`;
        suffix += 1;
      }
    }
    used.add(candidate.toLocaleLowerCase("en-US"));
    return candidate;
  });
}

function safeBatchError(error) {
  return error instanceof PdfToMarkdownError
    ? pdfToMarkdownMessage(error.code)
    : GENERIC_ERROR_MESSAGE;
}

function isAbortError(error) {
  return error?.name === "AbortError";
}

function isSuccessfulRecord(record) {
  return record && typeof record === "object" && typeof record.markdown === "string";
}

function failureCode(record) {
  return typeof record?.code === "string" ? record.code : "conversion_failed";
}

export function createPdfToMarkdownClient(root, options = {}) {
  if (!root || typeof root.querySelector !== "function") {
    throw new TypeError("A PDF to Markdown root element is required.");
  }

  const convertPdfBatchImpl = requireCallable(
    options.convertPdfBatch ?? convertPdfBatch,
    "convertPdfBatch",
  );
  const buildPdfBatchDownloadImpl = requireCallable(
    options.buildPdfBatchDownload ?? buildPdfBatchDownload,
    "buildPdfBatchDownload",
  );
  const AbortControllerCtor = requireCallable(
    options.AbortControllerCtor ?? globalThis.AbortController,
    "AbortController",
  );
  const createElement = requireCallable(
    options.createElement ?? ((name) => document.createElement(name)),
    "createElement",
  );
  const addBeforeUnload = requireCallable(
    options.addBeforeUnload
      ?? ((listener) => globalThis.addEventListener?.("beforeunload", listener, { once: true })),
    "addBeforeUnload",
  );
  const clipboard = options.clipboard ?? globalThis.navigator?.clipboard;

  const fileInput = query(root, "[data-file-input]");
  const dropTarget = query(root, "[data-drop-target]");
  const fileLedger = query(root, "[data-file-ledger]");
  const convertButton = query(root, "[data-convert]");
  const progressPanel = query(root, "[data-progress-panel]");
  const status = query(root, "[data-status]");
  const progress = query(root, "[data-progress]");
  const cancelButton = query(root, "[data-cancel]");
  const errorPanel = query(root, "[data-error]");
  const errorHeading = query(errorPanel, "h2");
  const errorMessage = query(root, "[data-error-message]");
  const resultPanel = query(root, "[data-result]");
  const resultHeading = query(resultPanel, "h2");
  const resultSummary = query(root, "[data-result-summary]");
  const resultFailures = query(root, "[data-result-failures]");
  const resultFailureList = query(root, "[data-result-failure-list]");
  const resultSelectWrap = query(root, "[data-result-select-wrap]");
  const resultSelect = query(root, "[data-result-select]");
  const warningPanel = query(root, "[data-warning-panel]");
  const warningList = query(root, "[data-warnings]");
  const output = query(root, "[data-markdown-output]");
  const copyButton = query(root, "[data-copy]");
  const copyStatus = query(root, "[data-copy-status]");
  const downloadButton = query(root, "[data-download]");
  const downloadAnchor = query(root, "[data-download-anchor]");
  const resetButtons = [...root.querySelectorAll("[data-reset]")];
  const summaryElements = Object.freeze({
    pages: query(root, "[data-summary-pages]"),
    words: query(root, "[data-summary-words]"),
    headings: query(root, "[data-summary-headings]"),
    listItems: query(root, "[data-summary-list-items]"),
    tables: query(root, "[data-summary-tables]"),
    pagesWithoutText: query(root, "[data-summary-empty-pages]"),
  });

  const downloadLifecycle = createPdfDownloadLifecycle({
    createObjectURL: options.createObjectURL,
    revokeObjectURL: options.revokeObjectURL,
    BlobCtor: options.BlobCtor,
  });
  let ledgerEntries = [];
  let queuedFiles = [];
  let resultFiles = [];
  let selectedResultIndex = 0;
  let activeConversion = null;
  let activeDownload = null;
  let interactionGeneration = 0;

  function setConversionBusy(busy) {
    fileInput.disabled = busy;
    convertButton.disabled = busy || queuedFiles.length === 0;
    dropTarget.setAttribute("aria-disabled", String(busy));
    if (!busy) dropTarget.classList.remove("is-dragging");
  }

  function setDownloadAvailable() {
    downloadButton.disabled = resultFiles.length === 0 || activeDownload !== null;
    downloadButton.textContent = resultFiles.length > 1 ? "Download ZIP" : "Download .md";
  }

  function clearSummary() {
    for (const element of Object.values(summaryElements)) element.textContent = "0";
  }

  function clearDownloadUrl() {
    downloadLifecycle.clear();
    downloadAnchor.removeAttribute("href");
    downloadAnchor.removeAttribute("download");
  }

  function invalidateActiveDownload() {
    if (!activeDownload) return false;
    const task = activeDownload;
    task.controller.abort();
    copyStatus.textContent = "";
    setDownloadAvailable();
    return true;
  }

  function setInteractionStatus(message) {
    if (activeDownload) return false;
    copyStatus.textContent = message;
    return true;
  }

  function renderLedger() {
    fileLedger.replaceChildren(...ledgerEntries.map((entry, index) => {
      const row = createElement("li");
      const reason = entry.failure ? pdfToMarkdownMessage(failureCode(entry.failure)) : "";
      row.textContent = `${entry.filename} · ${entry.status}${reason ? ` · ${reason}` : ""}`;
      if (queuedFiles.length) {
        row.className = "tools-file-row";
        row.append(createFileRemoveButton(createElement, entry.filename, () => {
          if (activeConversion || !queuedFiles.length) return;
          queuedFiles = queuedFiles.filter((_, position) => position !== index);
          ledgerEntries = ledgerEntries.filter((_, position) => position !== index);
          renderLedger();
          setConversionBusy(false);
          focusAfterFileRemoval(fileLedger, index, fileInput);
        }));
      }
      return row;
    }));
    fileLedger.hidden = ledgerEntries.length === 0;
  }

  function renderWarnings(warnings) {
    const values = Array.isArray(warnings) ? warnings : [];
    warningList.replaceChildren(...values.map((warning) => {
      const item = createElement("li");
      item.textContent = typeof warning === "string"
        ? warning
        : "Review the converted document for layout issues.";
      return item;
    }));
    warningPanel.hidden = values.length === 0;
  }

  function renderSummary(summary = {}) {
    summaryElements.pages.textContent = numberText(summary.pages);
    summaryElements.words.textContent = numberText(summary.words);
    summaryElements.headings.textContent = numberText(summary.headings);
    summaryElements.listItems.textContent = numberText(summary.listItems);
    summaryElements.tables.textContent = numberText(summary.tables);
    summaryElements.pagesWithoutText.textContent = numberText(summary.pagesWithoutText);
  }

  function renderSelectedResult() {
    const selected = resultFiles[selectedResultIndex];
    output.value = selected?.markdown ?? "";
    renderSummary(selected?.summary);
    renderWarnings(selected?.warnings);
    resultSelect.value = String(selectedResultIndex);
  }

  function persistSelectedEdit() {
    const selected = resultFiles[selectedResultIndex];
    if (!selected) return false;
    const markdown = String(output.value ?? "");
    if (selected.markdown === markdown) return false;
    resultFiles = resultFiles.map((entry, index) => index === selectedResultIndex
      ? Object.freeze({ ...entry, markdown })
      : entry);
    invalidateActiveDownload();
    clearDownloadUrl();
    return true;
  }

  function clearResultState() {
    resultFiles = [];
    selectedResultIndex = 0;
    output.value = "";
    resultSelect.replaceChildren();
    resultSelect.value = "0";
    resultSelectWrap.hidden = true;
    resultSummary.textContent = "";
    resultFailureList.replaceChildren();
    resultFailures.hidden = true;
    warningList.replaceChildren();
    warningPanel.hidden = true;
    clearSummary();
    copyStatus.textContent = "";
    resultPanel.hidden = true;
    setDownloadAvailable();
  }

  function showError(message) {
    progressPanel.hidden = true;
    resultPanel.hidden = true;
    warningPanel.hidden = true;
    errorPanel.hidden = false;
    errorMessage.textContent = message;
    if (typeof errorHeading.focus === "function") errorHeading.focus();
  }

  function renderFailures(records) {
    const failures = records.filter((record) => !isSuccessfulRecord(record));
    resultFailureList.replaceChildren(...failures.map((failure) => {
      const item = createElement("li");
      item.textContent = `${displayFilename(failure)}: ${pdfToMarkdownMessage(failureCode(failure))}`;
      return item;
    }));
    resultFailures.hidden = failures.length === 0;
    return failures;
  }

  function renderResult(records) {
    const failures = renderFailures(records);
    const selectorLabels = resultSelectorLabels(resultFiles);
    resultSelect.replaceChildren(...resultFiles.map((entry, index) => {
      const option = createElement("option");
      option.value = String(index);
      option.textContent = selectorLabels[index];
      return option;
    }));
    selectedResultIndex = 0;
    resultSelectWrap.hidden = resultFiles.length < 2;
    const readyLabel = resultFiles.length === 1 ? "Markdown file" : "Markdown files";
    const failureLabel = failures.length === 1 ? "PDF could" : "PDFs could";
    resultSummary.textContent = `${resultFiles.length} ${readyLabel} ready.${failures.length ? ` ${failures.length} ${failureLabel} not be converted.` : ""}`;
    renderSelectedResult();
    errorPanel.hidden = true;
    progressPanel.hidden = true;
    resultPanel.hidden = false;
    setDownloadAvailable();
    if (typeof resultHeading.focus === "function") resultHeading.focus();
  }

  function reset({ focus = true } = {}) {
    interactionGeneration += 1;
    activeConversion?.controller.abort();
    invalidateActiveDownload();
    activeConversion = null;
    clearDownloadUrl();
    queuedFiles = [];
    ledgerEntries = [];
    fileLedger.replaceChildren();
    fileLedger.hidden = true;
    fileInput.value = "";
    clearResultState();
    errorPanel.hidden = true;
    errorMessage.textContent = "The PDF could not be processed.";
    progressPanel.hidden = true;
    status.textContent = "Preparing the PDFs.";
    progress.value = 0;
    progress.max = 1;
    progress.removeAttribute("value");
    progress.removeAttribute("max");
    setConversionBusy(false);
    setDownloadAvailable();
    if (focus && typeof fileInput.focus === "function") fileInput.focus();
  }

  function reportProgress(update, task) {
    if (activeConversion !== task || task.generation !== interactionGeneration) return;
    const index = update?.index;
    if (!Number.isInteger(index) || index < 0 || index >= ledgerEntries.length) return;
    const total = Number.isInteger(update?.total) && update.total > 0
      ? update.total
      : ledgerEntries.length;
    const state = update.status === "completed"
      ? "completed"
      : update.status === "failed" ? "failed" : "converting";
    ledgerEntries = ledgerEntries.map((entry, entryIndex) => entryIndex === index
      ? Object.freeze({ ...entry, status: state })
      : entry);
    renderLedger();
    progress.max = total;
    progress.value = Math.min(total, index + (state === "converting" ? 0 : 1));
    const position = Math.min(total, index + 1);
    if (state === "converting") {
      const hasPage = Number.isInteger(update.page)
        && Number.isInteger(update.pageTotal)
        && update.page >= 0
        && update.pageTotal > 0;
      const page = hasPage ? Math.min(update.pageTotal, update.page) : null;
      status.textContent = `Converting PDF ${position} of ${total}${hasPage ? ` · page ${page} of ${update.pageTotal}` : ""}.`;
    } else if (state === "completed") {
      status.textContent = `Converted PDF ${position} of ${total}.`;
    } else {
      status.textContent = `Could not convert PDF ${position} of ${total}.`;
    }
  }

  function clearPreviousConversion() {
    interactionGeneration += 1;
    invalidateActiveDownload();
    clearDownloadUrl();
    clearResultState();
    errorPanel.hidden = true;
  }

  function readyEntries(files) {
    return files.map((file) => Object.freeze({
      filename: displayFilename(file),
      status: "ready",
      failure: null,
    }));
  }

  function queueFiles(nextFiles) {
    if (activeConversion || !nextFiles.length) return;
    clearPreviousConversion();
    progressPanel.hidden = true;
    queuedFiles = nextFiles;
    ledgerEntries = readyEntries(queuedFiles);
    renderLedger();
    setConversionBusy(false);
  }

  async function convertFiles(files, entries) {
    if (activeConversion || !files.length) return false;
    clearPreviousConversion();
    const generation = interactionGeneration;
    queuedFiles = [];
    ledgerEntries = entries;
    progressPanel.hidden = false;
    progress.value = 0;
    progress.max = files.length;
    status.textContent = "Preparing the PDFs.";
    renderLedger();
    setConversionBusy(true);

    const controller = new AbortControllerCtor();
    const task = { controller, generation };
    activeConversion = task;
    try {
      const result = await convertPdfBatchImpl(files, {
        signal: controller.signal,
        onProgress: (update) => reportProgress(update, task),
      });
      if (activeConversion !== task || generation !== interactionGeneration) return false;
      if (!result || !Array.isArray(result.files) || !Array.isArray(result.outputs)) {
        throw new TypeError("Invalid PDF batch result");
      }

      const records = result.files;
      ledgerEntries = ledgerEntries.map((entry, index) => {
        const record = records[index];
        if (isSuccessfulRecord(record)) {
          return Object.freeze({ ...entry, status: "completed", failure: null });
        }
        const failure = record && typeof record === "object"
          ? record
          : Object.freeze({ filename: entry.filename, code: "conversion_failed" });
        return Object.freeze({ ...entry, status: "failed", failure });
      });
      renderLedger();
      resultFiles = records.filter(isSuccessfulRecord);
      activeConversion = null;
      setConversionBusy(false);
      progressPanel.hidden = true;
      if (resultFiles.length === 0) {
        setDownloadAvailable();
        showError(ALL_FAILURE_MESSAGE);
        return false;
      }

      renderResult(records);
      status.textContent = resultFiles.length === 1 ? "Markdown ready." : "Markdown files ready.";
      return true;
    } catch (error) {
      if (activeConversion !== task || generation !== interactionGeneration) return false;
      if (isAbortError(error)) {
        activeConversion = null;
        progressPanel.hidden = true;
        setConversionBusy(false);
        setDownloadAvailable();
        return false;
      }
      activeConversion = null;
      const blocked = error instanceof PdfToMarkdownError
        && (error.code === "pdf_count_limit" || error.code === "pdf_batch_size_limit");
      const code = error instanceof PdfToMarkdownError ? error.code : "conversion_failed";
      ledgerEntries = ledgerEntries.map((entry) => Object.freeze({
        ...entry,
        status: blocked ? "blocked" : "failed",
        failure: Object.freeze({ filename: entry.filename, code }),
      }));
      renderLedger();
      setConversionBusy(false);
      setDownloadAvailable();
      showError(safeBatchError(error));
      return false;
    }
  }

  async function processFiles(nextFiles) {
    if (activeConversion) return false;
    fileInput.value = "";
    const files = Array.from(nextFiles ?? []);
    return convertFiles(files, readyEntries(files));
  }

  function processFile(file) {
    return processFiles(file ? [file] : []);
  }

  async function copy() {
    if (resultPanel.hidden || resultFiles.length === 0) return false;
    persistSelectedEdit();
    const generation = interactionGeneration;
    const value = output.value;
    if (typeof clipboard?.writeText !== "function") {
      setInteractionStatus(COPY_FAILURE_MESSAGE);
      return false;
    }
    try {
      await clipboard.writeText(value);
      if (generation !== interactionGeneration || resultPanel.hidden) return false;
      setInteractionStatus("Copied Markdown.");
      return true;
    } catch {
      if (generation !== interactionGeneration || resultPanel.hidden) return false;
      setInteractionStatus(COPY_FAILURE_MESSAGE);
      return false;
    }
  }

  async function download() {
    if (resultFiles.length === 0 || resultPanel.hidden || activeDownload) return false;
    persistSelectedEdit();
    const generation = interactionGeneration;
    const controller = new AbortControllerCtor();
    const task = { controller, generation };
    activeDownload = task;
    setDownloadAvailable();
    copyStatus.textContent = DOWNLOAD_PENDING_MESSAGE;
    try {
      const packageResult = await buildPdfBatchDownloadImpl(resultFiles, {
        signal: controller.signal,
      });
      if (activeDownload !== task || generation !== interactionGeneration || controller.signal.aborted) {
        return false;
      }
      if (!packageResult || !packageResult.blob || typeof packageResult.filename !== "string") {
        throw new TypeError("Invalid PDF download package");
      }
      const url = downloadLifecycle.replaceBlob(packageResult.blob);
      downloadAnchor.href = url;
      downloadAnchor.download = packageResult.filename;
      downloadAnchor.click();
      copyStatus.textContent = "";
      return true;
    } catch (error) {
      if (activeDownload !== task || generation !== interactionGeneration) return false;
      if (isAbortError(error) || controller.signal.aborted) {
        copyStatus.textContent = "";
        return false;
      }
      copyStatus.textContent = DOWNLOAD_FAILURE_MESSAGE;
      return false;
    } finally {
      if (activeDownload === task) {
        activeDownload = null;
        setDownloadAvailable();
      }
    }
  }

  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = "";
    queueFiles(files);
  });
  convertButton.addEventListener("click", () => convertFiles(queuedFiles, ledgerEntries));
  for (const type of ["dragenter", "dragover"]) {
    dropTarget.addEventListener(type, (event) => {
      event.preventDefault();
      if (!activeConversion) dropTarget.classList.add("is-dragging");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    dropTarget.addEventListener(type, (event) => {
      event.preventDefault();
      dropTarget.classList.remove("is-dragging");
    });
  }
  dropTarget.addEventListener("drop", (event) => (
    queueFiles(Array.from(event.dataTransfer?.files ?? []))
  ));
  cancelButton.addEventListener("click", () => reset());
  for (const button of resetButtons) button.addEventListener("click", () => reset());
  copyButton.addEventListener("click", () => copy());
  downloadButton.addEventListener("click", () => download());
  output.addEventListener("input", () => {
    setInteractionStatus("");
    persistSelectedEdit();
  });
  resultSelect.addEventListener("change", () => {
    persistSelectedEdit();
    const index = Number(resultSelect.value);
    if (Number.isInteger(index) && index >= 0 && index < resultFiles.length) {
      selectedResultIndex = index;
    }
    renderSelectedResult();
    setInteractionStatus("");
  });
  addBeforeUnload(() => reset({ focus: false }));

  reset({ focus: false });
  return Object.freeze({
    processFiles,
    processFile,
    reset,
    copy,
    download,
    refreshDownload: download,
    get busy() {
      return activeConversion !== null;
    },
  });
}
