export const MAXIMUM_ZIP_BYTES = 100 * 1024 * 1024;
export const OVERLEAF_ORIGIN = "https://www.overleaf.com";
export const isProjectId = (value) => typeof value === "string" && /^[a-f\d]{24}$/iu.test(value);

export async function readOverleafZip(projectId, {
  fetchImpl = globalThis.fetch,
  maximum = MAXIMUM_ZIP_BYTES,
  sendChunk,
  signal,
} = {}) {
  if (!isProjectId(projectId)) throw new Error("invalid_project");
  let response;
  try {
    response = await fetchImpl(new URL("/project/" + projectId + "/download/zip", OVERLEAF_ORIGIN).href, {
      method: "GET",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      signal,
    });
  } catch {
    throw new Error("overleaf_access");
  }
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!response.ok || !response.body || !["application/zip", "application/x-zip-compressed", "application/octet-stream"].includes(type)) {
    void response.body?.cancel().catch(() => {});
    throw new Error("overleaf_access");
  }
  const length = response.headers.get("content-length");
  const encoded = response.headers.get("content-encoding");
  const declaredSize = /^\d+$/u.test(length ?? "") && (!encoded || encoded === "identity") ? Number(length) : null;
  if (declaredSize !== null && declaredSize > maximum) {
    void response.body.cancel().catch(() => {});
    throw new Error("source_too_large");
  }

  const reader = response.body.getReader();
  const prefix = new Uint8Array(4);
  let prefixSize = 0;
  let total = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) throw new Error("source_too_large");
      let offset = 0;
      if (prefixSize < 4) {
        offset = Math.min(4 - prefixSize, value.byteLength);
        prefix.set(value.subarray(0, offset), prefixSize);
        prefixSize += offset;
        if (prefixSize < 4) continue;
        if (prefix[0] !== 80 || prefix[1] !== 75 || ![0x0304, 0x0506, 0x0708].includes(prefix[2] * 256 + prefix[3])) {
          throw new Error("overleaf_access");
        }
        await sendChunk(prefix, declaredSize);
      }
      for (let index = offset; index < value.byteLength; index += 24 * 1024) {
        signal?.throwIfAborted();
        await sendChunk(value.subarray(index, index + 24 * 1024), declaredSize);
      }
    }
    if (prefixSize < 4) throw new Error("overleaf_access");
    return total;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
