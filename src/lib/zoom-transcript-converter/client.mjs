import { createFileRemoveButton, focusAfterFileRemoval } from "../file-removal.mjs";
import { buildBatchDownload } from "./archive.mjs";
import { convertTranscriptBatch } from "./converter.mjs";
import { TRANSCRIPT_LIMITS } from "./constants.mjs";
import { TranscriptInputError } from "./decode.mjs";
import { extractParticipantId } from "./normalize.mjs";

const ACCEPTED_NAME = /\.(?:vtt|txt)$/iu;
const SAFE_FAILURE_MESSAGES = Object.freeze({
  invalid_file: "Transcript file metadata is invalid.",
  unsupported_extension: "Transcript files must end in .txt or .vtt.",
  file_size_limit: "A transcript file exceeds the size limit.",
  empty_content: "Transcript content is empty.",
  binary_content: "Transcript content appears to be binary.",
  character_limit: "Transcript content exceeds the character limit.",
  batch_character_limit: "Transcript files exceed the batch character limit.",
  no_usable_turns: "Transcript has no usable turns.",
  turn_limit: "Transcript turns exceed the batch limit.",
});
const SAFE_BATCH_MESSAGES = Object.freeze({
  file_count_limit: "Too many transcript files were selected.",
  batch_size_limit: "Transcript files exceed the batch size limit.",
});

function query(root, selector) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Missing Zoom transcript converter control: ${selector}`);
  return element;
}

function callable(value, name) {
  if (typeof value !== "function") throw new TypeError(`${name} must be callable`);
  return value;
}

function filename(value) {
  return String(value?.name ?? "");
}

function displayFilename(value) {
  return String(value?.filename ?? value?.name ?? "");
}

function sourceType(value) {
  return /\.vtt$/iu.test(filename(value)) ? "VTT" : /\.txt$/iu.test(filename(value)) ? "TXT" : "Unknown";
}

function safeError(error) {
  if (error instanceof TranscriptInputError && SAFE_BATCH_MESSAGES[error.code]) {
    return SAFE_BATCH_MESSAGES[error.code];
  }
  return "The transcripts could not be converted. Review the file list and try again.";
}

function safeFailureMessage(failure) {
  return SAFE_FAILURE_MESSAGES[failure?.code]
    ?? SAFE_BATCH_MESSAGES[failure?.code]
    ?? "Transcript conversion failed.";
}

function isAbort(error) {
  return error?.name === "AbortError";
}

function preservedNames(value) {
  return String(value ?? "").split(/[\n,]/u).map((name) => name.trim()).filter(Boolean);
}

export function createZoomTranscriptConverterClient(root, dependencies = {}) {
  if (!root || typeof root.querySelector !== "function") {
    throw new TypeError("A Zoom transcript converter root element is required.");
  }
  const convertTranscriptBatchImpl = callable(dependencies.convertTranscriptBatch ?? convertTranscriptBatch, "convertTranscriptBatch");
  const buildBatchDownloadImpl = callable(dependencies.buildBatchDownload ?? buildBatchDownload, "buildBatchDownload");
  const createElement = callable(dependencies.createElement ?? ((name) => document.createElement(name)), "createElement");
  const AbortControllerCtor = callable(dependencies.AbortControllerCtor ?? globalThis.AbortController, "AbortController");
  const createObjectURL = callable(dependencies.createObjectURL ?? globalThis.URL?.createObjectURL?.bind(globalThis.URL), "createObjectURL");
  const revokeObjectURL = callable(dependencies.revokeObjectURL ?? globalThis.URL?.revokeObjectURL?.bind(globalThis.URL), "revokeObjectURL");
  const addBeforeUnload = callable(dependencies.addBeforeUnload ?? ((listener) => globalThis.addEventListener?.("beforeunload", listener, { once: true })), "addBeforeUnload");

  const fileInput = query(root, "[data-file-input]");
  const dropTarget = query(root, "[data-drop-target]");
  const ledger = query(root, "[data-file-ledger]");
  const settings = query(root, "[data-settings]");
  const formatDocx = query(root, "[data-output-docx]");
  const formatTxt = query(root, "[data-output-txt]");
  const formatBoth = query(root, "[data-output-both]");
  const anonymize = query(root, "[data-anonymize]");
  const preserved = query(root, "[data-preserved-names]");
  const merge = query(root, "[data-merge-speakers]");
  const timestamps = query(root, "[data-include-timestamps]");
  const convertButton = query(root, "[data-convert]");
  const clearButton = query(root, "[data-clear]");
  const progressPanel = query(root, "[data-progress-panel]");
  const status = query(root, "[data-status]");
  const progress = query(root, "[data-progress]");
  const cancelButton = query(root, "[data-cancel]");
  const errorPanel = query(root, "[data-error]");
  const errorHeading = query(errorPanel, "h2");
  const errorMessage = query(root, "[data-error-message]");
  const failures = query(root, "[data-failures]");
  const resultPanel = query(root, "[data-result]");
  const resultHeading = query(resultPanel, "h2");
  const resultSummary = query(root, "[data-result-summary]");
  const resultFailurePanel = query(root, "[data-result-failures]");
  const resultFailureList = query(root, "[data-result-failure-list]");
  const previewSelect = query(root, "[data-preview-select]");
  const preview = query(root, "[data-preview]");
  const downloadLink = query(root, "[data-download]");
  const anotherButton = query(root, "[data-another]");
  const settingsControls = [formatDocx, formatTxt, formatBoth, anonymize, preserved, merge, timestamps];

  let files = [];
  let ledgerEntries = [];
  let selectionFailures = [];
  let generation = 0;
  let active = null;
  let downloadUrl = null;
  let previews = [];

  function revokeDownload() {
    const previous = downloadUrl;
    downloadUrl = null;
    downloadLink.removeAttribute("href");
    downloadLink.removeAttribute("download");
    if (previous) {
      try { revokeObjectURL(previous); } catch { /* cleanup is best effort */ }
    }
  }

  function setBusy(busy) {
    fileInput.disabled = busy;
    dropTarget.setAttribute("aria-disabled", String(busy));
    convertButton.disabled = busy || files.length === 0;
    clearButton.disabled = busy;
    for (const control of settingsControls) control.disabled = busy;
  }

  function hideOutcome() {
    progressPanel.hidden = true;
    errorPanel.hidden = true;
    resultPanel.hidden = true;
    failures.replaceChildren();
    resultFailurePanel.hidden = true;
    resultFailureList.replaceChildren();
  }

  function renderLedger() {
    ledger.replaceChildren(...ledgerEntries.map((entry, index) => {
      const row = createElement("li");
      const id = extractParticipantId(filename(entry.file)) || "No participant ID";
      const state = entry.accepted
        ? entry.status
        : "not accepted";
      const turns = Number.isInteger(entry.parsedTurns) && entry.parsedTurns >= 0
        ? `${entry.parsedTurns} ${entry.parsedTurns === 1 ? "turn" : "turns"}`
        : !entry.accepted || entry.status === "blocked" || entry.status === "failed" ? "not parsed" : "turn count pending";
      const details = entry.failure ? safeFailureMessage(entry.failure) : entry.warnings?.join(" ") ?? "";
      row.textContent = `${filename(entry.file)} · ${sourceType(entry.file)} · ${id} · ${state} · ${turns}${details ? ` · ${details}` : ""}`;
      if (!active && (entry.status === "ready" || entry.status === "blocked")) {
        row.className = "tools-file-row";
        row.append(createFileRemoveButton(createElement, filename(entry.file), () => {
          if (active) return;
          const remaining = ledgerEntries.filter((_, position) => position !== index);
          void setFiles(remaining.map((candidate) => candidate.file));
          focusAfterFileRemoval(ledger, index, fileInput);
        }));
      }
      return row;
    }));
    ledger.hidden = ledgerEntries.length === 0;
  }

  function showError(message, failureList = []) {
    progressPanel.hidden = true;
    resultPanel.hidden = true;
    errorPanel.hidden = false;
    errorMessage.textContent = message;
    failures.replaceChildren(...failureList.map((failure) => {
      const item = createElement("li");
      item.textContent = `${displayFilename(failure)}: ${safeFailureMessage(failure)}`;
      return item;
    }));
    if (typeof errorHeading.focus === "function") errorHeading.focus();
  }

  function settingsValue() {
    const format = formatBoth.checked ? "both" : formatTxt.checked ? "txt" : "docx";
    return {
      format,
      anonymize: anonymize.checked,
      replaceParticipantNames: anonymize.checked,
      merge: merge.checked,
      mergeConsecutive: merge.checked,
      includeTimestamps: timestamps.checked,
      preservedNames: preservedNames(preserved.value),
    };
  }

  function showPreview() {
    const index = Number.parseInt(previewSelect.value, 10);
    const selected = previews[index] ?? previews[0];
    preview.textContent = selected?.preview ?? "";
  }

  function renderResult(result) {
    previews = (result.files ?? []).filter((entry) => !entry.failure && typeof entry.preview === "string").slice(0, 100);
    previewSelect.replaceChildren(...previews.map((entry, index) => {
      const option = createElement("option");
      option.value = String(index);
      option.textContent = displayFilename(entry);
      return option;
    }));
    previewSelect.hidden = previews.length < 2;
    previewSelect.value = "0";
    showPreview();
    const resultFailures = result.failures ?? [];
    resultFailureList.replaceChildren(...resultFailures.map((failure) => {
      const item = createElement("li");
      item.textContent = `${displayFilename(failure)}: ${safeFailureMessage(failure)}`;
      return item;
    }));
    resultFailurePanel.hidden = resultFailures.length === 0;
    resultSummary.textContent = `${result.outputs.length} cleaned ${result.outputs.length === 1 ? "file" : "files"} ready.${resultFailures.length ? ` ${resultFailures.length} file${resultFailures.length === 1 ? "" : "s"} could not be converted.` : ""}`;
    resultPanel.hidden = false;
    if (typeof resultHeading.focus === "function") resultHeading.focus();
  }

  async function setFiles(nextFiles) {
    if (active) return false;
    revokeDownload();
    hideOutcome();
    const candidates = Array.from(nextFiles ?? []);
    const accepted = candidates.filter((file) => ACCEPTED_NAME.test(filename(file)));
    const acceptedBytes = accepted.reduce((total, file) => Number.isSafeInteger(file?.size) && file.size >= 0 ? total + file.size : total, 0);
    const batchFailures = [];
    if (accepted.length > TRANSCRIPT_LIMITS.files) batchFailures.push(Object.freeze({ filename: "Selection", code: "file_count_limit" }));
    if (acceptedBytes > TRANSCRIPT_LIMITS.batchBytes) batchFailures.push(Object.freeze({ filename: "Selection", code: "batch_size_limit" }));
    selectionFailures = candidates
      .filter((file) => !ACCEPTED_NAME.test(filename(file)))
      .map((file) => Object.freeze({ filename: filename(file), code: "unsupported_extension" }));
    const blocked = batchFailures.length > 0;
    files = blocked ? [] : accepted;
    ledgerEntries = candidates.map((file) => Object.freeze({
      file,
      accepted: ACCEPTED_NAME.test(filename(file)),
      status: blocked && ACCEPTED_NAME.test(filename(file)) ? "blocked" : "ready",
      warnings: [],
      parsedTurns: null,
      failure: ACCEPTED_NAME.test(filename(file))
        ? blocked ? batchFailures[0] : null
        : Object.freeze({ filename: filename(file), code: "unsupported_extension" }),
    }));
    renderLedger();
    setBusy(false);
    if (blocked) showError(batchFailures.map(safeFailureMessage).join(" "), batchFailures);
    else if (selectionFailures.length) showError("Some files were not accepted.", selectionFailures);
    return files.length > 0;
  }

  function reset({ focus = true } = {}) {
    generation += 1;
    active?.controller.abort();
    active = null;
    files = [];
    ledgerEntries = [];
    selectionFailures = [];
    previews = [];
    revokeDownload();
    fileInput.value = "";
    ledger.replaceChildren();
    ledger.hidden = true;
    previewSelect.replaceChildren();
    preview.textContent = "";
    progress.value = 0;
    progress.max = 1;
    status.textContent = "Waiting for transcripts.";
    hideOutcome();
    setBusy(false);
    if (focus && typeof fileInput.focus === "function") fileInput.focus();
  }

  async function convert() {
    if (active || files.length === 0) return null;
    revokeDownload();
    const run = ++generation;
    const controller = new AbortControllerCtor();
    active = { run, controller };
    hideOutcome();
    progressPanel.hidden = false;
    progress.max = files.length;
    progress.value = 0;
    status.textContent = "Preparing transcripts.";
    setBusy(true);
    renderLedger();
    try {
      const result = await convertTranscriptBatchImpl(files, {
        ...settingsValue(),
        signal: controller.signal,
        onProgress(update) {
          if (!active || active.run !== run || !Number.isInteger(update?.total)) return;
          progress.max = update.total;
          progress.value = Math.min(update.total, Math.max(0, update.index + (update.status === "processing" ? 0 : 1)));
          const completed = update.status === "processing" ? update.index : update.index + 1;
          status.textContent = `${update.status === "failed" ? "Could not convert" : update.status === "completed" ? "Converted" : "Converting"} ${displayFilename(update)} · ${completed} of ${update.total} completed.`;
          const matching = ledgerEntries.filter((entry) => entry.accepted)[update.index];
          if (matching) {
            ledgerEntries = ledgerEntries.map((entry) => entry === matching
              ? Object.freeze({ ...entry, status: update.status })
              : entry);
            renderLedger();
          }
        },
      });
      if (!active || active.run !== run) return null;
      let acceptedIndex = 0;
      ledgerEntries = ledgerEntries.map((entry) => {
        if (!entry.accepted) return entry;
        const fileResult = result.files?.[acceptedIndex];
        acceptedIndex += 1;
        return Object.freeze({
          ...entry,
          status: fileResult?.failure ? "failed" : "completed",
          warnings: fileResult?.warnings ?? [],
          parsedTurns: fileResult?.parsedTurns ?? null,
          failure: fileResult?.failure
            ? Object.freeze({ ...fileResult.failure, filename: displayFilename(fileResult) || filename(entry.file) })
            : null,
        });
      });
      renderLedger();
      const visibleResult = Object.freeze({
        ...result,
        failures: Object.freeze(ledgerEntries.flatMap((entry) => entry.failure ? [entry.failure] : [])),
      });
      if (!result.outputs?.length) {
        active = null;
        setBusy(false);
        progressPanel.hidden = true;
        showError("No transcripts could be converted.", visibleResult.failures);
        return null;
      }
      const packageResult = await buildBatchDownloadImpl(result.outputs, { signal: controller.signal });
      if (!packageResult || controller.signal.aborted || generation !== run) return null;
      const url = createObjectURL(packageResult.blob);
      revokeDownload();
      downloadUrl = url;
      downloadLink.href = url;
      downloadLink.download = packageResult.filename;
      active = null;
      setBusy(false);
      progressPanel.hidden = true;
      renderResult(visibleResult);
      return visibleResult;
    } catch (error) {
      if (!active || active.run !== run || isAbort(error)) return null;
      active = null;
      setBusy(false);
      renderLedger();
      showError(safeError(error));
      return null;
    }
  }

  fileInput.addEventListener("change", () => {
    const next = Array.from(fileInput.files ?? []);
    fileInput.value = "";
    if (next.length) return setFiles(next);
  });
  dropTarget.addEventListener("dragover", (event) => { if (!active) { event.preventDefault(); dropTarget.classList.add("is-dragging"); } });
  dropTarget.addEventListener("dragleave", () => dropTarget.classList.remove("is-dragging"));
  dropTarget.addEventListener("drop", (event) => { event.preventDefault(); dropTarget.classList.remove("is-dragging"); return setFiles(event.dataTransfer?.files); });
  convertButton.addEventListener("click", convert);
  clearButton.addEventListener("click", () => reset());
  cancelButton.addEventListener("click", () => reset());
  anotherButton.addEventListener("click", () => reset());
  previewSelect.addEventListener("change", showPreview);
  addBeforeUnload(() => revokeDownload());
  setBusy(false);
  return Object.freeze({ setFiles, convert, reset });
}
