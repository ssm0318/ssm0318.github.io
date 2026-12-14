import { LIMITS } from "../latex-flattener/constants.mjs";
import { assertZipBlob } from "./source-loader.mjs";

const CHANNEL = "jaewon-overleaf-helper-v1";
const ERRORS = Object.freeze({
  unavailable: "The Chrome helper could not start. Refresh the page and try again.",
  disconnected: "The Chrome helper disconnected. Refresh the page and try again.",
  cancelled: "Chrome import cancelled.",
  busy: "Finish the other Overleaf import, then try again.",
  permission_denied: "Chrome did not grant Overleaf access. Try again or upload a source ZIP.",
  overleaf_access: "Overleaf did not return a source ZIP. Open the project in Overleaf, confirm you have access, and try again.",
  timeout: "The Chrome import timed out. Try again or upload a source ZIP.",
  source_too_large: "The source archive is larger than the 100 MiB processing limit.",
  incomplete: "The Chrome helper returned an incomplete source ZIP. Try again or upload a source ZIP.",
});

export function importOverleafFromChrome(projectId, { signal, onProgress, win = globalThis.window } = {}) {
  if (typeof projectId !== "string" || !/^[a-f\d]{24}$/iu.test(projectId)) {
    return Promise.reject(new Error(ERRORS.overleaf_access));
  }
  const origin = win.location.origin;
  const id = crypto.randomUUID();
  const send = (type, fields = {}) => win.postMessage(
    { channel: CHANNEL, direction: "request", id, type, ...fields },
    origin,
  );
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    let phase = "connecting";
    let total = 0;
    let declaredSize;
    const chunks = [];
    const discovery = setTimeout(() => fail("Install or enable the Overleaf Chrome helper below, refresh this page, and try again."), 1500);
    const timeout = setTimeout(() => fail(ERRORS.timeout), 150000);

    function finish() {
      if (phase === "finished") return false;
      phase = "finished";
      clearTimeout(discovery);
      clearTimeout(timeout);
      win.removeEventListener("message", receive);
      signal?.removeEventListener("abort", aborted);
      return true;
    }
    function fail(error) {
      if (!finish()) return;
      send("cancel");
      reject(typeof error === "string" ? new Error(error) : error);
    }
    function aborted() { fail(signal.reason); }
    async function receive({ source, origin: senderOrigin, data }) {
      if (source !== win || senderOrigin !== origin || data?.channel !== CHANNEL ||
        data.direction !== "response" || data.id !== id) return;
      if (data.type === "error" || data.type === "disconnected") {
        const code = data.type === "error" ? data.code : "disconnected";
        fail(Object.hasOwn(ERRORS, code) ? ERRORS[code] : ERRORS.unavailable);
      } else if (data.type === "connected" && phase === "connecting") {
        clearTimeout(discovery);
        phase = "approval";
        onProgress?.("approval");
      } else if (data.type === "start" && phase === "approval") {
        phase = "download";
        onProgress?.("download");
      } else if (data.type === "chunk" && phase === "download") {
        const { bytes, declaredSize: size } = data;
        if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 1 || bytes.byteLength > 24576) {
          fail(ERRORS.incomplete);
          return;
        }
        if (total + bytes.byteLength > LIMITS.compressedBytes || size > LIMITS.compressedBytes) {
          fail(ERRORS.source_too_large);
          return;
        }
        if (size != null && (!Number.isSafeInteger(size) || size < total + bytes.byteLength ||
          (declaredSize !== undefined && declaredSize !== size))) {
          fail(ERRORS.incomplete);
          return;
        }
        declaredSize ??= size ?? undefined;
        chunks.push(bytes);
        total += bytes.byteLength;
        onProgress?.("download", { received: total, total: declaredSize });
      } else if (data.type === "complete" && phase === "download") {
        if (!total || (declaredSize !== undefined && total !== declaredSize)) {
          fail(ERRORS.incomplete);
          return;
        }
        phase = "validating";
        try {
          const file = new File(chunks, "overleaf-project.zip", { type: "application/zip" });
          await assertZipBlob(file);
          if (finish()) resolve(file);
        } catch {
          fail(ERRORS.incomplete);
        }
      }
    }
    signal?.addEventListener("abort", aborted, { once: true });
    win.addEventListener("message", receive);
    send("request", { projectId });
  });
}
