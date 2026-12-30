import {
  assertZipBlob,
  loadOverleafSource,
  SafeRelayImportError,
} from "../latex-tools/source-loader.mjs";
import { attachOverleafZipGuide } from "../latex-tools/overleaf-zip-guide.mjs";
import { bindZipRemoval, showZipSelection } from "../latex-tools/zip-selection.mjs";

const REVIEW_BATCH = 100;
const REVIEW_CATEGORIES = new Set(["minor", "substantial", "ignore"]);
const REVIEW_FILTERS = new Set(["all", ...REVIEW_CATEGORIES]);

export function createChangeMarkerRunLifecycle() {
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

export function clearOtherSource(side, selected) {
  if (!side?.urlInput || !side?.fileInput) {
    throw new TypeError("A source side requires URL and file inputs");
  }
  if (selected === "url") side.fileInput.value = "";
  else if (selected === "file") side.urlInput.value = "";
  else throw new TypeError("Selected source must be url or file");
}

export function createReviewModel(changes, batchSize = REVIEW_BATCH) {
  if (!Array.isArray(changes) || !Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new TypeError("A change array and positive batch size are required");
  }
  const byId = new Map();
  for (const change of changes) {
    if (
      !change ||
      typeof change.id !== "string" ||
      byId.has(change.id) ||
      !REVIEW_CATEGORIES.has(change.category)
    ) {
      throw new TypeError("The review change model is invalid");
    }
    byId.set(change.id, change);
  }
  const overrides = new Map();
  let filter = "all";
  let shown = batchSize;

  const effectiveCategory = (change) => overrides.get(change.id) ?? change.category;
  const filtered = () =>
    changes.filter(
      (change) => filter === "all" || effectiveCategory(change) === filter,
    );

  return Object.freeze({
    overrides,
    setFilter(next) {
      if (!REVIEW_FILTERS.has(next)) throw new TypeError("Unknown review filter");
      filter = next;
      shown = batchSize;
    },
    setOverride(id, category) {
      const change = byId.get(id);
      if (!change) throw new TypeError(`Unknown change: ${id}`);
      if (!REVIEW_CATEGORIES.has(category)) {
        throw new TypeError("Unknown review category");
      }
      if (category === change.category) overrides.delete(id);
      else overrides.set(id, category);
    },
    showMore() {
      shown += batchSize;
    },
    visible() {
      const values = filtered();
      return Object.freeze({
        filter,
        hasMore: values.length > shown,
        items: Object.freeze(
          values.slice(0, shown).map((change) =>
            Object.freeze({
              ...change,
              category: effectiveCategory(change),
            }),
          ),
        ),
        total: values.length,
      });
    },
    counts() {
      const counts = { ignored: 0, minor: 0, substantial: 0, total: changes.length };
      for (const change of changes) {
        const category = effectiveCategory(change);
        if (category === "ignore") counts.ignored += 1;
        else counts[category] += 1;
      }
      return Object.freeze(counts);
    },
  });
}

export function markerProgressLabel({ side, stage } = {}) {
  if (stage === "comparison") return "Comparing consolidated manuscripts…";
  const stageLabel = {
    download: "Downloading source ZIP",
    inspection: "Inspecting project files",
    consolidation: "Consolidating the manuscript",
    packaging: "Packaging the marked project",
  }[stage] ?? "Processing project";
  const sideLabel =
    side === "revised" ? "Revised" : side === "original" ? "Original" : "Projects";
  return `${sideLabel}: ${stageLabel}…`;
}

export function createDownloadLifecycle({
  createObjectURL = URL.createObjectURL.bind(URL),
  revokeObjectURL = URL.revokeObjectURL.bind(URL),
} = {}) {
  let current = null;
  return Object.freeze({
    replace(blob) {
      if (current) revokeObjectURL(current);
      current = createObjectURL(blob);
      return current;
    },
    clear() {
      if (current) revokeObjectURL(current);
      current = null;
    },
  });
}

function query(root, selector) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Missing Change Marker control: ${selector}`);
  return element;
}

function sourceSide(root, side) {
  const panel = query(root, `[data-source-side="${side}"]`);
  return Object.freeze({
    panel,
    urlInput: query(panel, "[data-source-url]"),
    fileInput: query(panel, "[data-source-file]"),
    dropTarget: query(panel, "[data-source-drop]"),
    zipSelection: panel.querySelector("[data-zip-selection]"),
    removeZip: panel.querySelector("[data-remove-zip]"),
  });
}

function sideLabel(side) {
  return side === "revised" ? "Revised" : "Original";
}

export function markerWorkerErrorMessage(message = {}) {
  const detail =
    typeof message.error?.message === "string" && message.error.message
      ? message.error.message
      : "The projects could not be processed.";
  const prefix =
    message.side === "original" || message.side === "revised"
      ? `${sideLabel(message.side)} project: `
      : "";
  return `${prefix}${detail}`;
}

function warningDetail(warning) {
  if (typeof warning?.message === "string" && warning.message) {
    return warning.message;
  }
  if (typeof warning?.code === "string" && warning.code) return warning.code;
  return "Project warning";
}

export function markerReviewWarnings(message = {}) {
  return Object.freeze([
    ...(message.original?.warnings ?? []).map(
      (warning) => `Original: ${warningDetail(warning)}`,
    ),
    ...(message.warnings ?? []).map(
      (warning) => `Comparison: ${warningDetail(warning)}`,
    ),
    ...(message.revised?.warnings ?? []).map(
      (warning) => `Revised: ${warningDetail(warning)}`,
    ),
  ]);
}

export function createLatexChangeMarkerClient(root, options = {}) {
  if (typeof Element === "undefined" || !(root instanceof Element)) {
    throw new TypeError("A Change Marker root element is required");
  }

  const relayUrl = String(options.relayUrl ?? root.dataset.relayUrl ?? "").trim();
  const loadLink = options.loadOverleafSource ?? loadOverleafSource;
  const validateZip = options.assertZipBlob ?? assertZipBlob;
  const workerFactory =
    options.workerFactory ??
    (() =>
      new Worker(new URL("./processor.worker.mjs", import.meta.url), {
        type: "module",
      }));
  const original = sourceSide(root, "original");
  const revised = sourceSide(root, "revised");
  const zipGuides = new Map([original, revised].map((side) => [
    side,
    attachOverleafZipGuide(side.panel, side.urlInput, { relayUrl }),
  ]));
  const compareButton = query(root, "[data-compare]");
  const progressPanel = query(root, "[data-progress-panel]");
  const progressStatus = query(root, "[data-status]");
  const progressBar = query(root, "[data-progress]");
  const cancelButton = query(root, "[data-cancel]");
  const rootPanel = query(root, "[data-root-panel]");
  const rootHeading = query(rootPanel, "h2");
  const rootSide = query(rootPanel, "[data-root-side]");
  const rootOptions = query(rootPanel, "[data-root-options]");
  const rootContinue = query(rootPanel, "[data-choose-root]");
  const reviewPanel = query(root, "[data-review-panel]");
  const reviewHeading = query(reviewPanel, "h2");
  const reviewList = query(reviewPanel, "[data-review-list]");
  const showMore = query(reviewPanel, "[data-show-more]");
  const generateButton = query(reviewPanel, "[data-generate]");
  const layoutPanel = reviewPanel.querySelector("[data-download-layout]");
  const keepStructure = layoutPanel?.querySelector('input[name="keep-revised-structure"]');
  const layoutNote = layoutPanel?.querySelector("[data-layout-note]");
  const emptyReview = query(reviewPanel, "[data-review-empty]");
  const reviewWarningPanel = query(reviewPanel, "[data-review-warning-panel]");
  const reviewWarningList = query(reviewPanel, "[data-review-warnings]");
  const filterButtons = [...reviewPanel.querySelectorAll("[data-review-filter]")];
  const errorPanel = query(root, "[data-error]");
  const errorReset = query(errorPanel, "button");
  const resultPanel = query(root, "[data-result]");
  const resultHeading = query(resultPanel, "h2");
  const downloadLink = query(resultPanel, "[data-download]");
  const warningPanel = query(resultPanel, "[data-warning-panel]");
  const warningList = query(resultPanel, "[data-warnings]");
  const resetButtons = [...root.querySelectorAll("[data-reset]")];
  const sourceControls = [
    ...root.querySelectorAll(
      '[data-source-side] input, [data-open-overleaf], [data-remove-zip], [data-compare], input[name="marker-media-mode"]',
    ),
  ];
  const lifecycle = createChangeMarkerRunLifecycle();
  const download = createDownloadLifecycle({
    createObjectURL: options.createObjectURL,
    revokeObjectURL: options.revokeObjectURL,
  });
  let activeRun = null;
  let worker = null;
  let relayAbort = null;
  let reviewModel = null;
  let pendingRootSide = null;

  function setSourceBusy(busy) {
    for (const control of sourceControls) {
      control.disabled = busy;
    }
    cancelButton.hidden = !busy;
    for (const side of [original, revised]) {
      side.dropTarget.setAttribute("aria-disabled", String(busy));
    }
  }

  function hideStates() {
    progressPanel.hidden = true;
    rootPanel.hidden = true;
    reviewPanel.hidden = true;
    errorPanel.hidden = true;
    resultPanel.hidden = true;
  }

  function terminateWorker() {
    if (!worker) return;
    worker.postMessage?.({ type: "reset" });
    worker.terminate();
    worker = null;
  }

  function clearSourceValues() {
    for (const side of [original, revised]) {
      side.urlInput.value = "";
      zipGuides.get(side).update();
      side.fileInput.value = "";
      showZipSelection(side.zipSelection, side.fileInput, side.removeZip);
      side.dropTarget.classList.remove("is-dragging");
    }
  }

  function reset() {
    lifecycle.cancel();
    activeRun = null;
    relayAbort?.abort();
    relayAbort = null;
    terminateWorker();
    download.clear();
    downloadLink.removeAttribute("href");
    reviewModel = null;
    pendingRootSide = null;
    clearSourceValues();
    query(root, 'input[name="marker-media-mode"][value="include"]').checked = true;
    query(root, 'input[name="color-mode"][value="two"]').checked = true;
    reviewList.replaceChildren();
    reviewWarningList.replaceChildren();
    rootOptions.replaceChildren();
    warningList.replaceChildren();
    hideStates();
    setSourceBusy(false);
    progressStatus.textContent = "Ready to compare two projects.";
    progressBar.removeAttribute("value");
    (original.urlInput.disabled ? original.fileInput : original.urlInput).focus();
  }

  function showError(message, run) {
    if (!lifecycle.isCurrent(run)) return;
    lifecycle.finish(run);
    activeRun = null;
    relayAbort?.abort();
    relayAbort = null;
    terminateWorker();
    setSourceBusy(false);
    hideStates();
    errorPanel.hidden = false;
    query(errorPanel, "p").textContent = message;
    errorReset.focus();
  }

  function renderCounts() {
    const counts = reviewModel?.counts() ?? {
      total: 0,
      minor: 0,
      substantial: 0,
      ignored: 0,
    };
    for (const key of ["total", "minor", "substantial", "ignored"]) {
      query(reviewPanel, `[data-count-${key}]`).textContent = String(counts[key]);
    }
  }

  function reviewCard(change) {
    const item = document.createElement("li");
    item.className = "change-review-item";
    item.dataset.changeId = change.id;
    const changeNumber = Number(change.id.split("-").at(-1)) || "";
    const changeLabel = `Change ${changeNumber}`.trim();
    const heading = document.createElement("h3");
    heading.textContent = changeLabel;
    heading.tabIndex = -1;
    const excerpt = document.createElement("p");
    excerpt.className = "change-excerpt";
    excerpt.textContent = change.excerpt || "Revised text change";
    const fieldset = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = `Classify ${changeLabel}`;
    fieldset.append(legend);
    for (const [value, labelText] of [
      ["minor", "Minor"],
      ["substantial", "Substantial"],
      ["ignore", "Do not mark"],
    ]) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = `category-${change.id}`;
      input.value = value;
      input.checked = change.category === value;
      input.addEventListener("change", () => {
        if (!input.checked || !reviewModel) return;
        const activeFilter = reviewModel.visible().filter;
        reviewModel.setOverride(change.id, value);
        if (activeFilter === "all") {
          renderCounts();
        } else {
          renderReview();
          filterButtons
            .find(({ dataset }) => dataset.reviewFilter === activeFilter)
            ?.focus();
        }
      });
      const text = document.createElement("span");
      text.textContent = labelText;
      label.append(input, text);
      fieldset.append(label);
    }
    item.append(heading, excerpt, fieldset);
    return item;
  }

  function renderReview() {
    if (!reviewModel) return;
    const visible = reviewModel.visible();
    reviewList.replaceChildren(...visible.items.map(reviewCard));
    showMore.hidden = !visible.hasMore;
    emptyReview.hidden = visible.total !== 0;
    renderCounts();
    for (const button of filterButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.reviewFilter === visible.filter),
      );
    }
  }

  function showReview(message, run) {
    if (!lifecycle.isCurrent(run)) return;
    reviewModel = createReviewModel(message.changes ?? []);
    progressPanel.hidden = true;
    rootPanel.hidden = true;
    errorPanel.hidden = true;
    reviewPanel.hidden = false;
    generateButton.disabled = message.changes?.length === 0;
    if (keepStructure && layoutNote) {
      const allowed = message.canPreserveStructure === true;
      layoutPanel.hidden = !message.changes?.length;
      keepStructure.checked = false;
      keepStructure.disabled = !allowed;
      layoutNote.textContent = allowed
        ? "Use the revised files instead of one consolidated .tex file when all marks can be mapped safely."
        : "The source layouts don’t match or re-use the same file. Only a flattened ZIP is available.";
    }
    const reviewWarnings = markerReviewWarnings(message);
    reviewWarningList.replaceChildren(
      ...reviewWarnings.map((warning) => {
        const item = document.createElement("li");
        item.textContent = warning;
        return item;
      }),
    );
    reviewWarningPanel.hidden = reviewWarnings.length === 0;
    renderReview();
    reviewHeading.focus();
  }

  function showRootChoice(message, run) {
    if (!lifecycle.isCurrent(run)) return;
    pendingRootSide = message.side === "revised" ? "revised" : "original";
    progressPanel.hidden = true;
    rootPanel.hidden = false;
    rootSide.textContent = `${sideLabel(pendingRootSide)} project`;
    rootOptions.replaceChildren(
      ...(message.candidates ?? []).map((candidate, index) => {
        const label = document.createElement("label");
        label.className = "root-choice-option";
        const input = document.createElement("input");
        input.type = "radio";
        input.name = "marker-root-document";
        input.value = candidate;
        input.checked = index === 0;
        const path = document.createElement("code");
        path.textContent = candidate;
        label.append(input, path);
        return label;
      }),
    );
    rootHeading.focus();
  }

  function showResult(message, run) {
    if (!lifecycle.isCurrent(run)) return;
    lifecycle.finish(run);
    activeRun = null;
    reviewModel = null;
    pendingRootSide = null;
    clearSourceValues();
    reviewList.replaceChildren();
    reviewWarningList.replaceChildren();
    rootOptions.replaceChildren();
    setSourceBusy(false);
    terminateWorker();
    hideStates();
    resultPanel.hidden = false;
    downloadLink.href = download.replace(message.archive);
    downloadLink.download = message.filename;
    query(resultPanel, "[data-summary-output]").textContent = message.filename;
    const layoutSummary = resultPanel.querySelector("[data-summary-layout]");
    if (layoutSummary) layoutSummary.textContent = message.layout === "preserve" ? "Revised folder structure" : "Flattened";
    const marker = message.summary?.changeMarker ?? {};
    query(resultPanel, "[data-summary-original-root]").textContent =
      message.original?.root ?? "—";
    query(resultPanel, "[data-summary-revised-root]").textContent =
      message.revised?.root ?? "—";
    query(resultPanel, "[data-summary-original-sources]").textContent = String(
      message.original?.summary?.sourceFileCount ?? 0,
    );
    query(resultPanel, "[data-summary-revised-sources]").textContent = String(
      message.revised?.summary?.sourceFileCount ?? 0,
    );
    query(resultPanel, "[data-summary-color-mode]").textContent =
      marker.colorMode === "one" ? "One color" : "Two colors";
    query(resultPanel, "[data-summary-minor]").textContent = String(marker.minor ?? 0);
    query(resultPanel, "[data-summary-substantial]").textContent = String(
      marker.substantial ?? 0,
    );
    query(resultPanel, "[data-summary-ignored]").textContent = String(
      marker.ignored ?? 0,
    );
    query(resultPanel, "[data-summary-unsafe]").textContent = String(
      marker.unsafeUnmarked ?? 0,
    );
    query(resultPanel, "[data-summary-attachments]").textContent = String(
      message.summary?.attachmentsIncluded ?? 0,
    );
    query(resultPanel, "[data-summary-omitted]").textContent = String(
      message.summary?.attachmentsOmitted ?? 0,
    );
    warningList.replaceChildren(
      ...(message.warnings ?? []).map((warning) => {
        const item = document.createElement("li");
        item.textContent = warning.message || warning.code || "Project warning";
        return item;
      }),
    );
    warningPanel.hidden = (message.warnings ?? []).length === 0;
    resultHeading.focus();
  }

  function attachWorker(run) {
    terminateWorker();
    worker = workerFactory();
    worker.addEventListener("message", ({ data }) => {
      if (!lifecycle.isCurrent(run) || !data || typeof data !== "object") return;
      if (data.type === "progress") {
        hideStates();
        progressPanel.hidden = false;
        progressStatus.textContent = markerProgressLabel(data);
        if (data.phase === "complete") progressBar.value = 1;
        else progressBar.removeAttribute("value");
      } else if (data.type === "root-choice") {
        showRootChoice(data, run);
      } else if (data.type === "review-ready") {
        showReview(data, run);
      } else if (data.type === "complete") {
        showResult(data, run);
      } else if (data.type === "error") {
        showError(markerWorkerErrorMessage(data), run);
      }
    });
    worker.addEventListener("error", () => {
      showError("The local comparison stopped unexpectedly. Reset and try again.", run);
    });
    return worker;
  }

  function sourceSelection(elements) {
    const file = elements.fileInput.files?.[0];
    if (file) return Object.freeze({ file, value: null });
    const value = elements.urlInput.value.trim();
    if (!value) throw new Error("A link or ZIP is required.");
    if (!relayUrl) throw new Error("Link import is unavailable; use a ZIP.");
    return Object.freeze({ file: null, value });
  }

  async function loadSide(side, selection, run) {
    if (!lifecycle.isCurrent(run)) throw new DOMException("Cancelled", "AbortError");
    const { file, value } = selection;
    if (file) {
      await validateZip(file);
      return {
        source: file,
        name: file.name,
        configuredRoot: "",
      };
    }
    const source = await loadLink({
      relayUrl,
      value,
      signal: relayAbort.signal,
    });
    if (!lifecycle.isCurrent(run)) throw new DOMException("Cancelled", "AbortError");
    return {
      source: source.blob,
      name: source.name,
      configuredRoot: source.configuredRoot,
    };
  }

  async function startComparison() {
    if (lifecycle.busy) return;
    for (const side of [original, revised]) {
      const guide = zipGuides.get(side);
      if (!side.fileInput.files?.length && guide.update()) {
        guide.focus();
        return;
      }
    }
    const run = lifecycle.begin();
    if (run === null) return;
    const omitMedia =
      query(root, 'input[name="marker-media-mode"]:checked').value === "omit";
    activeRun = run;
    download.clear();
    downloadLink.removeAttribute("href");
    reviewModel = null;
    pendingRootSide = null;
    reviewList.replaceChildren();
    reviewWarningList.replaceChildren();
    rootOptions.replaceChildren();
    warningList.replaceChildren();
    hideStates();
    setSourceBusy(true);
    progressPanel.hidden = false;
    progressBar.removeAttribute("value");
    progressStatus.focus();
    relayAbort = new AbortController();
    try {
      const originalSelection = sourceSelection(original);
      const revisedSelection = sourceSelection(revised);
      progressStatus.textContent = "Downloading original and revised source ZIPs…";
      const [originalSource, revisedSource] = await Promise.all([
        loadSide("original", originalSelection, run).catch((error) => {
          if (error?.name !== "AbortError") relayAbort?.abort();
          throw Object.freeze({ error, side: "original" });
        }),
        loadSide("revised", revisedSelection, run).catch((error) => {
          if (error?.name !== "AbortError") relayAbort?.abort();
          throw Object.freeze({ error, side: "revised" });
        }),
      ]);
      if (!lifecycle.isCurrent(run)) return;
      relayAbort = null;
      const processor = attachWorker(run);
      processor.postMessage({
        type: "start",
        omitMedia,
        original: originalSource,
        revised: revisedSource,
      });
    } catch (failure) {
      const error = failure?.error ?? failure;
      if (error?.name === "AbortError") return;
      const message =
        error instanceof SafeRelayImportError
          ? error.message
          : error?.message || "The projects could not be loaded.";
      showError(`${sideLabel(failure?.side ?? "original")} project: ${message}`, run);
    }
  }

  for (const [side, elements] of [
    ["original", original],
    ["revised", revised],
  ]) {
    bindZipRemoval(elements.removeZip, elements.fileInput);
    elements.urlInput.addEventListener("input", () => {
      if (elements.urlInput.value) clearOtherSource(elements, "url");
      showZipSelection(elements.zipSelection, elements.fileInput, elements.removeZip);
    });
    elements.fileInput.addEventListener("change", () => {
      if (elements.fileInput.files?.length) clearOtherSource(elements, "file");
      showZipSelection(elements.zipSelection, elements.fileInput, elements.removeZip);
      zipGuides.get(elements).update();
    });
    for (const type of ["dragenter", "dragover"]) {
      elements.dropTarget.addEventListener(type, (event) => {
        event.preventDefault();
        if (!lifecycle.busy) elements.dropTarget.classList.add("is-dragging");
      });
    }
    for (const type of ["dragleave", "drop"]) {
      elements.dropTarget.addEventListener(type, (event) => {
        event.preventDefault();
        elements.dropTarget.classList.remove("is-dragging");
      });
    }
    elements.dropTarget.addEventListener("drop", (event) => {
      const file = event.dataTransfer?.files?.[0];
      if (!file || lifecycle.busy) return;
      try {
        const transfer = new DataTransfer();
        transfer.items.add(file);
        elements.fileInput.files = transfer.files;
        clearOtherSource(elements, "file");
        showZipSelection(elements.zipSelection, elements.fileInput, elements.removeZip);
        zipGuides.get(elements).update();
      } catch {
        elements.fileInput.click();
      }
    });
    if (!relayUrl) {
      const notice = elements.panel.querySelector("[data-relay-notice]");
      if (notice) notice.hidden = false;
    }
    void side;
  }

  compareButton.addEventListener("click", () => void startComparison());
  rootContinue.addEventListener("click", () => {
    const choice = rootOptions.querySelector(
      'input[name="marker-root-document"]:checked',
    );
    if (!choice || !worker || !pendingRootSide) return;
    rootPanel.hidden = true;
    progressPanel.hidden = false;
    progressStatus.textContent = markerProgressLabel({
      side: pendingRootSide,
      stage: "consolidation",
    });
    progressStatus.focus();
    worker.postMessage({
      type: "select-root",
      side: pendingRootSide,
      root: choice.value,
    });
  });
  for (const button of filterButtons) {
    button.addEventListener("click", () => {
      reviewModel?.setFilter(button.dataset.reviewFilter);
      renderReview();
    });
  }
  showMore.addEventListener("click", () => {
    const previouslyVisible = reviewList.children.length;
    reviewModel?.showMore();
    renderReview();
    const firstNewHeading = reviewList.children[previouslyVisible]?.querySelector("h3");
    (firstNewHeading ?? reviewHeading).focus();
  });
  generateButton.addEventListener("click", () => {
    if (!worker || !reviewModel) return;
    reviewPanel.hidden = true;
    progressPanel.hidden = false;
    progressStatus.textContent = markerProgressLabel({
      side: "revised",
      stage: "packaging",
    });
    progressStatus.focus();
    worker.postMessage({
      type: "generate",
      overrides: new Map(reviewModel.overrides),
      colorMode: query(root, 'input[name="color-mode"]:checked').value,
      ...(keepStructure?.checked && !keepStructure.disabled ? { layout: "preserve" } : {}),
    });
  });
  cancelButton.addEventListener("click", reset);
  for (const button of resetButtons) button.addEventListener("click", reset);
  globalThis.addEventListener?.(
    "beforeunload",
    () => {
      lifecycle.cancel();
      relayAbort?.abort();
      terminateWorker();
      download.clear();
    },
    { once: true },
  );

  hideStates();
  setSourceBusy(false);
  return Object.freeze({ reset });
}
