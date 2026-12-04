const UNSAFE_FILENAME = /[\\/\u0000-\u001F\u007F]+/gu;

function abortIfNeeded(signal) {
  if (!signal?.aborted) return;
  const error = new Error("PDF download was cancelled.");
  error.name = "AbortError";
  throw error;
}

function safeMarkdownFilename(filename) {
  const cleaned = String(filename ?? "")
    .replace(UNSAFE_FILENAME, " ")
    .replace(/[. ]+$/gu, "")
    .trim();
  const basename = cleaned.replace(/\.md$/iu, "");
  return basename ? `${basename}.md` : "markdown.md";
}

function uniqueMarkdownNames(outputs) {
  const used = new Set();
  return outputs.map((output) => {
    const filename = safeMarkdownFilename(output?.filename);
    const base = filename.slice(0, -3);
    let candidate = filename;
    let suffix = 2;
    while (used.has(candidate.toLocaleLowerCase("en-US"))) {
      candidate = `${base}-${suffix}.md`;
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
  };
}

export async function buildPdfBatchDownload(outputs, dependencies = {}) {
  const items = Array.isArray(outputs) ? outputs : [];
  if (items.length === 0) return null;
  if (items.length === 1) {
    const item = items[0];
    return Object.freeze({
      filename: safeMarkdownFilename(item?.filename),
      blob: new Blob([item?.markdown ?? ""], { type: "text/markdown;charset=utf-8" }),
      format: "markdown",
    });
  }

  abortIfNeeded(dependencies.signal);
  const { ZipWriter, BlobWriter, TextReader } = await resolveZipDependencies(dependencies);
  abortIfNeeded(dependencies.signal);
  const writer = new ZipWriter(new BlobWriter("application/zip"));
  let closed = false;
  try {
    const names = uniqueMarkdownNames(items);
    for (let index = 0; index < items.length; index += 1) {
      abortIfNeeded(dependencies.signal);
      await writer.add(
        names[index],
        new TextReader(items[index]?.markdown ?? ""),
        { signal: dependencies.signal },
      );
      abortIfNeeded(dependencies.signal);
    }
    abortIfNeeded(dependencies.signal);
    const blob = await writer.close();
    closed = true;
    return Object.freeze({ filename: "pdfs-to-markdown.zip", blob, format: "zip" });
  } finally {
    if (!closed) await writer.close().catch(() => undefined);
  }
}
