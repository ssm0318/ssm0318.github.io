import { classifyOverleafLink, overleafBrowserProjectId } from "./source-loader.mjs";
import { importOverleafFromChrome } from "./chrome-overleaf-import.mjs";

export function attachOverleafZipGuide(container, input, { relayUrl, open = globalThis.open, onZip } = {}) {
  const guide = container.querySelector("[data-overleaf-zip-guide]");
  const button = guide?.querySelector("[data-open-overleaf]");
  const chromePanel = guide?.querySelector("[data-overleaf-chrome]");
  const importButton = guide?.querySelector("[data-import-overleaf-chrome]");
  const cancelButton = guide?.querySelector("[data-cancel-overleaf-chrome]");
  const status = guide?.querySelector("[data-chrome-import-status]");
  const editorHint = guide?.querySelector("[data-overleaf-editor-hint]");
  let run;
  let previousValue;

  const linkForBrowser = () => {
    const link = classifyOverleafLink(input.value);
    return link && (link.kind === "browser" || !relayUrl) ? link : null;
  };
  function showStatus(message) {
    if (!status) return;
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
  }
  function stop(message = "") {
    if (run) {
      const controller = run;
      run = undefined;
      controller.abort();
    }
    if (cancelButton) cancelButton.hidden = true;
    if (importButton) importButton.removeAttribute("aria-disabled");
    showStatus(message);
  }
  function update() {
    const link = linkForBrowser();
    const projectId = overleafBrowserProjectId(input.value);
    if (previousValue !== input.value) stop();
    previousValue = input.value;
    if (guide) guide.hidden = !link;
    if (chromePanel) chromePanel.hidden = !(onZip && projectId);
    if (editorHint) editorHint.hidden = !(onZip && link?.kind === "browser" && !projectId);
    return Boolean(link);
  }
  async function start() {
    const projectId = overleafBrowserProjectId(input.value);
    if (!projectId || !onZip || run || importButton.disabled) return;
    const controller = new AbortController();
    run = controller;
    importButton.setAttribute("aria-disabled", "true");
    cancelButton.hidden = false;
    showStatus("Connecting to the Chrome helper…");
    let lastByteUpdate = 0;
    try {
      const file = await importOverleafFromChrome(projectId, {
        signal: controller.signal,
        onProgress(phase, progress) {
          if (run !== controller) return;
          if (phase === "approval") {
            showStatus("Waiting for you to approve this project in the Chrome window…");
          } else if (progress?.total) {
            showStatus(`Downloading source from Overleaf… ${Math.floor(progress.received / progress.total * 100)}%`);
          } else if (progress?.received) {
            if (performance.now() - lastByteUpdate < 250) return;
            lastByteUpdate = performance.now();
            showStatus(`Downloading source from Overleaf… ${Math.ceil(progress.received / 1024).toLocaleString()} KB received`);
          } else {
            showStatus("Downloading the source ZIP from Overleaf…");
          }
        },
      });
      if (run !== controller) return;
      run = undefined;
      stop("Source imported from Overleaf.");
      onZip(file);
    } catch (error) {
      if (run === controller || (!run && !controller.signal.aborted)) stop(error.message);
    }
  }
  importButton?.addEventListener("click", start);
  cancelButton?.addEventListener("click", () => {
    stop("Chrome import cancelled.");
    importButton?.focus();
  });
  button?.addEventListener("click", () => {
    const link = linkForBrowser();
    if (link) open?.call(globalThis, link.url, "_blank", "noopener,noreferrer");
  });
  input.addEventListener("input", update);
  update();
  return {
    update,
    get offersChrome() { return Boolean(chromePanel && !chromePanel.hidden); },
    cancel() { if (run) stop(); },
    focus() {
      (chromePanel && !chromePanel.hidden ? importButton : button)?.focus();
    },
  };
}
