import { createChangeMarkerController } from "./controller.mjs";

const isWorkerRuntime =
  typeof WorkerGlobalScope !== "undefined" &&
  globalThis instanceof WorkerGlobalScope &&
  typeof globalThis.addEventListener === "function";

if (isWorkerRuntime) {
  const controller = createChangeMarkerController({
    postMessage(message) {
      globalThis.postMessage(message);
    },
  });
  globalThis.addEventListener("message", ({ data }) => {
    void controller.handleMessage(data);
  });
}
