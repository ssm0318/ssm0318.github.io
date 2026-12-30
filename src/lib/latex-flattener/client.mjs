import {
  assertZipBlob,
  loadOverleafSource,
  normalizePublicOverleafViewUrl,
  relayFailureMessage,
  SafeRelayImportError,
} from "../latex-tools/source-loader.mjs";
import { attachOverleafZipGuide } from "../latex-tools/overleaf-zip-guide.mjs";
import { bindZipRemoval, showZipSelection } from "../latex-tools/zip-selection.mjs";

export { normalizePublicOverleafViewUrl, relayFailureMessage };

export function remainsEnabledWhileBusy(control, cancelButton, chooseRootButton) {
  return (
    control === cancelButton ||
    control === chooseRootButton ||
    control.hasAttribute("data-reset")
  );
}

export function clearSourceInputs(urlInput, fileInput, outputTitleInput) {
  urlInput.value = "";
  fileInput.value = "";
  if (outputTitleInput) outputTitleInput.value = "";
}

export function focusTransitionHeading(heading) {
  if (typeof heading?.focus !== "function") return false;
  heading.focus();
  return true;
}

export function createClientRunLifecycle() {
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

function query(root, selector) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Missing LaTeX flattener control: ${selector}`);
  return element;
}

export function createLatexFlattenerClient(root, options = {}) {
  if (!(root instanceof Element)) throw new TypeError("A tool root element is required.");

  const relayUrl = String(options.relayUrl ?? root.dataset.relayUrl ?? "").trim();
  const urlInput = query(root, "#overleaf-url");
  const importButton = query(root, "[data-import-button]");
  const relayNotice = query(root, "[data-relay-notice]");
  const fileInput = query(root, "#project-zip");
  const zipSelection = query(root, "[data-zip-selection]");
  const removeZip = query(root, "[data-remove-zip]");
  const outputTitleInput = query(root, "#output-title");
  const renameMainInput = query(root, "#rename-main");
  const dropTarget = query(root, "[data-drop-target]");
  const progressPanel = query(root, "[data-progress-panel]");
  const status = query(root, "[data-status]");
  const progressBar = query(root, "[data-progress]");
  const cancelButton = query(root, "[data-cancel]");
  const rootPanel = query(root, "[data-root-panel]");
  const rootHeading = query(rootPanel, "h2");
  const rootOptions = query(root, "[data-root-options]");
  const chooseRootButton = query(root, "[data-choose-root]");
  const errorPanel = query(root, "[data-error]");
  const resultPanel = query(root, "[data-result]");
  const resultHeading = query(resultPanel, "h2");
  const downloadLink = query(root, "[data-download]");
  const warningPanel = query(root, "[data-warning-panel]");
  const warningList = query(root, "[data-warnings]");
  const resetButtons = [...root.querySelectorAll("[data-reset]")];
  const inputControls = [...root.querySelectorAll("input, button")];

  let worker = null;
  let downloadUrl = null;
  let activeInputType = "";
  let activeRun = null;
  let relayAbortController = null;
  const lifecycle = createClientRunLifecycle();
  const zipGuide = attachOverleafZipGuide(root, urlInput, { relayUrl });

  relayNotice.hidden = Boolean(relayUrl);

  function revokeDownload() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = null;
    downloadLink.removeAttribute("href");
  }

  function setBusy(busy) {
    for (const control of inputControls) {
      if (remainsEnabledWhileBusy(control, cancelButton, chooseRootButton)) continue;
      control.disabled = busy;
    }
    renameMainInput.disabled = busy || !outputTitleInput.value.trim();
    dropTarget.setAttribute("aria-disabled", String(busy));
    if (busy) dropTarget.classList.remove("is-dragging");
    cancelButton.hidden = !busy;
  }

  function hideStates() {
    progressPanel.hidden = true;
    rootPanel.hidden = true;
    errorPanel.hidden = true;
    resultPanel.hidden = true;
    warningPanel.hidden = true;
  }

  function reset() {
    lifecycle.cancel();
    activeRun = null;
    relayAbortController?.abort();
    relayAbortController = null;
    if (worker) worker.terminate();
    worker = null;
    revokeDownload();
    activeInputType = "";
    clearSourceInputs(urlInput, fileInput, outputTitleInput);
    showZipSelection(zipSelection, fileInput, removeZip);
    renameMainInput.checked = false;
    zipGuide.update();
    rootOptions.replaceChildren();
    warningList.replaceChildren();
    hideStates();
    setBusy(false);
    status.textContent = "Ready for a project.";
    progressBar.removeAttribute("value");
  }

  function showError(message, run) {
    if (!lifecycle.isCurrent(run)) return;
    lifecycle.finish(run);
    activeRun = null;
    relayAbortController?.abort();
    relayAbortController = null;
    if (worker) worker.terminate();
    worker = null;
    setBusy(false);
    progressPanel.hidden = true;
    rootPanel.hidden = true;
    resultPanel.hidden = true;
    errorPanel.hidden = false;
    errorPanel.querySelector("p").textContent = message;
  }

  function stageLabel(message) {
    if (message.stage === "download") return "Downloading the source ZIP…";
    if (message.stage === "inspection") return "Inspecting project files…";
    if (message.stage === "packaging") return "Packaging the project ZIP…";
    if (message.stage === "consolidation") {
      return message.path ? `Flattening from ${message.path}…` : "Combining the LaTeX source…";
    }
    if (message.stage === "collection" && message.path) {
      return `Preserving ${message.path}…`;
    }
    if (message.stage === "collection") return "Preserving the project files…";
    return "Processing the project…";
  }

  function showRootChoice(candidates, run) {
    if (!lifecycle.isCurrent(run)) return;
    progressPanel.hidden = true;
    rootPanel.hidden = false;
    rootOptions.replaceChildren(
      ...candidates.map((candidate, index) => {
        const label = document.createElement("label");
        label.className = "root-choice-option";
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "root-document";
        radio.value = candidate;
        radio.required = true;
        if (index === 0) radio.checked = true;
        const path = document.createElement("code");
        path.textContent = candidate;
        label.append(radio, path);
        return label;
      }),
    );
    focusTransitionHeading(rootHeading);
  }

  function numberText(value) {
    return Number.isFinite(value) ? String(value) : "0";
  }

  function rootReasonText(reason) {
    return {
      configured: "Overleaf project setting",
      "main.tex": "Top-level main.tex",
      detected: "Detected document markers",
      "selected-by-user": "Selected by you",
    }[reason] || "Detected automatically";
  }

  function fillPathList(selector, paths) {
    const list = query(resultPanel, selector);
    const values = Array.isArray(paths) ? paths : [];
    list.replaceChildren(
      ...(values.length ? values : ["None"]).map((value) => {
        const item = document.createElement("li");
        const path = document.createElement("code");
        path.textContent = value;
        item.append(path);
        return item;
      }),
    );
  }

  function showResult(message, run) {
    if (!lifecycle.isCurrent(run)) return;
    lifecycle.finish(run);
    activeRun = null;
    const { summary = {}, warnings = [] } = message;
    if (worker) worker.terminate();
    worker = null;
    setBusy(false);
    progressPanel.hidden = true;
    rootPanel.hidden = true;
    errorPanel.hidden = true;
    resultPanel.hidden = false;
    revokeDownload();
    downloadUrl = URL.createObjectURL(message.archive);
    downloadLink.href = downloadUrl;
    downloadLink.download = message.filename;
    query(resultPanel, "[data-summary-input]").textContent = activeInputType;
    query(resultPanel, "[data-summary-output]").textContent = message.filename;
    query(resultPanel, "[data-summary-folder]").textContent = summary.outputFolder || "—";
    query(resultPanel, "[data-summary-root]").textContent = summary.root || "—";
    query(resultPanel, "[data-summary-root-reason]").textContent = rootReasonText(
      message.rootReason,
    );
    query(resultPanel, "[data-summary-sources]").textContent = numberText(
      summary.sourceFileCount,
    );
    query(resultPanel, "[data-summary-bib-files]").textContent = numberText(
      summary.bibliographyFileCount,
    );
    query(resultPanel, "[data-summary-attachments]").textContent = numberText(
      summary.attachmentsIncluded,
    );
    query(resultPanel, "[data-summary-omitted]").textContent = numberText(
      summary.attachmentsOmitted,
    );
    query(resultPanel, "[data-summary-total]").textContent = numberText(
      summary.totalFileCount,
    );
    fillPathList("[data-source-paths]", summary.sourceFiles);
    fillPathList("[data-bibliography-paths]", summary.bibliographyFiles);
    fillPathList("[data-attachment-paths]", summary.attachmentFiles);
    fillPathList("[data-omitted-paths]", summary.omittedFiles);
    query(resultPanel, "[data-omitted-files]").hidden = !summary.omittedFiles?.length;

    warningList.replaceChildren(
      ...warnings.map((warning) => {
        const item = document.createElement("li");
        item.textContent = warning.message || warning.code || "Project warning";
        return item;
      }),
    );
    warningPanel.hidden = warnings.length === 0;
    status.textContent = "Project ZIP ready to download.";
    focusTransitionHeading(resultHeading);
  }

  function createWorker(run) {
    if (worker) worker.terminate();
    worker = new Worker(new URL("./processor.worker.mjs", import.meta.url), {
      type: "module",
    });
    worker.addEventListener("message", ({ data }) => {
      if (!lifecycle.isCurrent(run)) return;
      if (!data || typeof data !== "object") return;
      if (data.type === "progress") {
        progressPanel.hidden = false;
        status.textContent = stageLabel(data);
        if (data.stage === "packaging" && data.phase === "complete") progressBar.value = 1;
        return;
      }
      if (data.type === "root-choice") {
        showRootChoice(data.candidates || [], run);
        return;
      }
      if (data.type === "complete") {
        showResult(data, run);
        return;
      }
      if (data.type === "error") {
        showError(data.error?.message || "The project could not be processed.", run);
      }
    });
    worker.addEventListener("error", () => {
      showError(
        "The local processor stopped unexpectedly. Please reset and try again.",
        run,
      );
    });
    return worker;
  }

  function beginSourceRun() {
    const run = lifecycle.begin();
    if (run === null) return null;
    activeRun = run;
    setBusy(true);
    return run;
  }

  async function processBlob(blob, { name, configuredRoot = "", inputType }, run) {
    if (!lifecycle.isCurrent(run)) return;
    hideStates();
    revokeDownload();
    activeInputType = inputType;
    progressPanel.hidden = false;
    progressBar.removeAttribute("value");
    status.textContent = "Validating the source ZIP…";
    await assertZipBlob(blob);
    if (!lifecycle.isCurrent(run)) return;
    status.textContent = "Inspecting project files…";
    const processor = createWorker(run);
    processor.postMessage({
      type: "process",
      source: blob,
      name,
      outputTitle: outputTitleInput.value,
      outputMode: "flatten",
      renameMain: renameMainInput.checked,
      configuredRoot,
      omitMedia: query(root, 'input[name="media-mode"]:checked').value === "omit",
    });
  }

  async function importOverleaf(value, run) {
    if (!lifecycle.isCurrent(run)) return;
    hideStates();
    revokeDownload();
    activeInputType = "Public Overleaf view link";
    progressPanel.hidden = false;
    status.textContent = "Downloading the source ZIP…";
    const abortController = new AbortController();
    relayAbortController = abortController;
    const source = await loadOverleafSource({
      relayUrl,
      value,
      signal: abortController.signal,
    });
    if (relayAbortController === abortController) relayAbortController = null;
    if (!lifecycle.isCurrent(run)) return;
    await processBlob(source.blob, source, run);
  }

  function startProject() {
    if (lifecycle.busy) return;
    const file = fileInput.files?.[0];
    if (file) {
      const run = beginSourceRun();
      if (run === null) return;
      void processBlob(file, { name: file.name, inputType: "Local ZIP upload" }, run).catch(
        (error) => showError(error.message, run),
      );
      return;
    }
    if (zipGuide.update()) {
      zipGuide.focus();
      return;
    }
    const run = beginSourceRun();
    if (run === null) return;
    if (!urlInput.value.trim() || !relayUrl) {
      showError(relayUrl ? "Paste an Overleaf link or choose a source ZIP." : "Choose a source ZIP. Link import is unavailable here.", run);
      return;
    }
    void importOverleaf(urlInput.value, run).catch((error) => {
      if (error.name === "AbortError") return;
      const message =
        error instanceof SafeRelayImportError
          ? error.message
          : relayFailureMessage(null, 0);
      showError(message, run);
    });
  }

  importButton.addEventListener("click", startProject);
  bindZipRemoval(removeZip, fileInput);
  urlInput.addEventListener("input", () => {
    if (urlInput.value) fileInput.value = "";
    showZipSelection(zipSelection, fileInput, removeZip);
  });
  outputTitleInput.addEventListener("input", () => {
    const hasTitle = Boolean(outputTitleInput.value.trim());
    renameMainInput.disabled = lifecycle.busy || !hasTitle;
    if (!hasTitle) renameMainInput.checked = false;
  });
  urlInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    importButton.click();
  });

  fileInput.addEventListener("change", () => {
    if (fileInput.files?.length) urlInput.value = "";
    showZipSelection(zipSelection, fileInput, removeZip);
    zipGuide.update();
  });

  for (const type of ["dragenter", "dragover"]) {
    dropTarget.addEventListener(type, (event) => {
      event.preventDefault();
      dropTarget.classList.add("is-dragging");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    dropTarget.addEventListener(type, (event) => {
      event.preventDefault();
      dropTarget.classList.remove("is-dragging");
    });
  }
  dropTarget.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!file || lifecycle.busy) return;
    try {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      fileInput.files = transfer.files;
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    } catch {
      fileInput.click();
    }
  });

  chooseRootButton.addEventListener("click", () => {
    const choice = rootOptions.querySelector('input[name="root-document"]:checked');
    if (!choice || !worker || !lifecycle.isCurrent(activeRun)) return;
    rootPanel.hidden = true;
    progressPanel.hidden = false;
    status.textContent = `Preparing ${choice.value}…`;
    worker.postMessage({ type: "select-root", root: choice.value });
  });
  cancelButton.addEventListener("click", reset);
  for (const button of resetButtons) button.addEventListener("click", reset);
  globalThis.addEventListener?.(
    "beforeunload",
    () => {
      lifecycle.cancel();
      relayAbortController?.abort();
      worker?.terminate();
      revokeDownload();
    },
    { once: true },
  );

  return Object.freeze({ reset });
}
