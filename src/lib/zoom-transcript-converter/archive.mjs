const UNSAFE_FILENAME = /[\\/\u0000-\u001F\u007F]+/gu;

function abortIfNeeded(signal) {
  if (signal?.aborted) {
    const error = new Error("Transcript export was cancelled.");
    error.name = "AbortError";
    throw error;
  }
}

function safeArchiveFilename(filename, format) {
  const extension = format === "docx" ? "docx" : "txt";
  const cleaned = String(filename ?? "")
    .replace(UNSAFE_FILENAME, " ")
    .replace(/[. ]+$/gu, "")
    .trim();
  const suffix = new RegExp(`\\.${extension}$`, "iu");
  return suffix.test(cleaned) ? cleaned : `${cleaned || "transcript"}.${extension}`;
}

function uniqueArchiveNames(outputs) {
  const used = new Set();
  return outputs.map((output) => {
    const filename = safeArchiveFilename(output?.filename, output?.format);
    const match = /^(.*?)(\.[^.]+)$/u.exec(filename);
    const base = match?.[1] || filename;
    const extension = match?.[2] || "";
    let candidate = filename;
    let suffix = 2;
    while (used.has(candidate.toLocaleLowerCase("en-US"))) {
      candidate = `${base}-${suffix}${extension}`;
      suffix += 1;
    }
    used.add(candidate.toLocaleLowerCase("en-US"));
    return candidate;
  });
}

async function resolveZipDependencies(dependencies) {
  const zip = await (dependencies.loadZip ?? (() => import("@zip.js/zip.js")))();
  return {
    ZipWriter: dependencies.ZipWriter ?? zip.ZipWriter,
    BlobWriter: dependencies.BlobWriter ?? zip.BlobWriter,
    TextReader: dependencies.TextReader ?? zip.TextReader,
    BlobReader: dependencies.BlobReader ?? zip.BlobReader,
  };
}

export async function buildBatchDownload(outputs, dependencies = {}) {
  const items = Array.isArray(outputs) ? outputs : [];
  if (items.length === 0) return null;
  if (items.length === 1) return items[0];

  const { signal } = dependencies;
  const { ZipWriter, BlobWriter, TextReader, BlobReader } = await resolveZipDependencies(dependencies);
  const writer = new ZipWriter(new BlobWriter("application/zip"));
  let closed = false;
  try {
    const names = uniqueArchiveNames(items);
    for (let index = 0; index < items.length; index += 1) {
      abortIfNeeded(signal);
      const item = items[index];
      const reader = item.format === "docx"
        ? new BlobReader(item.blob)
        : new TextReader(await item.blob.text());
      await writer.add(names[index], reader, item.format === "docx" ? { level: 0 } : undefined);
    }
    abortIfNeeded(signal);
    const blob = await writer.close();
    closed = true;
    return Object.freeze({ filename: "zoom-transcripts-cleaned.zip", blob, format: "zip" });
  } finally {
    if (!closed) await writer.close().catch(() => undefined);
  }
}
