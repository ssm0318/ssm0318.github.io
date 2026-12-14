import { isProjectId, OVERLEAF_ORIGIN, readOverleafZip } from "./download.mjs";

const button = document.getElementById("approve");
const status = document.getElementById("status");
const project = document.getElementById("project");
const port = chrome.runtime.connect({ name: "overleaf-approve-v1:" + location.hash.slice(1) });
const heartbeat = setInterval(() => port.postMessage({ type: "keepalive" }), 20000);
const controller = new AbortController();
let projectId;
let acknowledge;

port.onMessage.addListener((message) => {
  if (!projectId && message?.type === "project" && isProjectId(message.id)) {
    projectId = message.id;
    project.href = OVERLEAF_ORIGIN + "/project/" + projectId;
    project.textContent = "View project " + projectId;
    project.hidden = false;
    button.disabled = false;
    status.textContent = "Ready for approval.";
  } else if (message?.type === "received") {
    acknowledge?.();
  }
});
port.onDisconnect.addListener(() => {
  clearInterval(heartbeat);
  acknowledge?.();
  controller.abort();
  button.disabled = true;
  status.textContent = "This request ended. Return to the Tools tab to try again.";
});
document.getElementById("cancel").addEventListener("click", () => window.close());

button.addEventListener("click", async (event) => {
  if (!event.isTrusted || !projectId || button.disabled) return;
  button.disabled = true;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]);
  try {
    const permitted = await chrome.permissions.request({ origins: [OVERLEAF_ORIGIN + "/*"] });
    if (!permitted) {
      port.postMessage({ type: "error", code: "permission_denied" });
      return;
    }
    signal.throwIfAborted();
    port.postMessage({ type: "start" });
    status.textContent = "Retrieving the source ZIP from Overleaf…";
    await readOverleafZip(projectId, {
      signal,
      sendChunk: (chunk, declaredSize) => new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        function aborted() {
          acknowledge = undefined;
          reject(signal.reason);
        }
        signal.addEventListener("abort", aborted, { once: true });
        acknowledge = () => {
          signal.removeEventListener("abort", aborted);
          acknowledge = undefined;
          resolve();
        };
        port.postMessage({ type: "chunk", bytes: btoa(String.fromCharCode(...chunk)), declaredSize });
      }),
    });
    port.postMessage({ type: "complete" });
  } catch (error) {
    if (!controller.signal.aborted) port.postMessage({
      type: "error",
      code: signal.aborted ? "timeout" : error.message === "source_too_large" ? "source_too_large" : "overleaf_access",
    });
  }
});
