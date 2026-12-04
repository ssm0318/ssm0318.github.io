import { PDF_TO_MARKDOWN_LIMITS } from "./constants.mjs";
import { PdfToMarkdownError } from "./diagnostic.mjs";

const TEXT_DIRECTIONS = new Set(["ltr", "rtl", "ttb"]);

function abortError() {
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  Object.defineProperty(error, "name", { value: "AbortError" });
  return error;
}

function isAbortError(error) {
  return error?.name === "AbortError";
}

function isPasswordError(error) {
  return error?.name === "PasswordException"
    || error?.constructor?.name === "PasswordException";
}

function roundCoordinate(value) {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function finiteMatrix(matrix) {
  return Array.isArray(matrix)
    && matrix.length === 6
    && matrix.every(Number.isFinite);
}

function multiplyTransforms(first, second) {
  return [
    first[0] * second[0] + first[2] * second[1],
    first[1] * second[0] + first[3] * second[1],
    first[0] * second[2] + first[2] * second[3],
    first[1] * second[2] + first[3] * second[3],
    first[0] * second[4] + first[2] * second[5] + first[4],
    first[1] * second[4] + first[3] * second[5] + first[5],
  ];
}

function normalizeText(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

function capCodePoints(value, limit) {
  let codePoints = 0;
  let end = 0;
  for (const character of value) {
    if (codePoints >= limit) {
      break;
    }
    codePoints += 1;
    end += character.length;
  }
  return value.slice(0, end);
}

function normalizeItem(source, viewportTransform) {
  if (typeof source?.type === "string") {
    return null;
  }
  const str = normalizeText(source?.str);
  if (!str || !finiteMatrix(source?.transform)) {
    return null;
  }
  if (!Number.isFinite(source.width)
    || source.width <= 0
    || !Number.isFinite(source.height)
    || source.height <= 0) {
    return null;
  }

  const transform = multiplyTransforms(viewportTransform, source.transform);
  if (!transform.every(Number.isFinite)) {
    return null;
  }

  const sourceHorizontalScale = Math.hypot(source.transform[0], source.transform[1]);
  const sourceVerticalScale = Math.hypot(source.transform[2], source.transform[3]);
  const fontSize = Math.hypot(transform[2], transform[3]);
  if (!Number.isFinite(sourceHorizontalScale)
    || sourceHorizontalScale <= 0
    || !Number.isFinite(sourceVerticalScale)
    || sourceVerticalScale <= 0
    || !Number.isFinite(fontSize)
    || fontSize <= 0) {
    return null;
  }

  const horizontalExtent = source.width / sourceHorizontalScale;
  const verticalExtent = source.height / sourceVerticalScale;
  const width = Math.abs(transform[0] * horizontalExtent)
    + Math.abs(transform[2] * verticalExtent);
  const height = Math.abs(transform[1] * horizontalExtent)
    + Math.abs(transform[3] * verticalExtent);
  if (!Number.isFinite(width)
    || width <= 0
    || !Number.isFinite(height)
    || height <= 0) {
    return null;
  }

  return {
    str,
    x: roundCoordinate(transform[4]),
    y: roundCoordinate(transform[5]),
    width: roundCoordinate(width),
    height: roundCoordinate(height),
    fontSize: roundCoordinate(fontSize),
    fontName: typeof source.fontName === "string" ? source.fontName : "",
    dir: TEXT_DIRECTIONS.has(source.dir) ? source.dir : "ltr",
    hasEOL: source.hasEOL === true,
  };
}

function metadataTitle(metadataResult) {
  const title = metadataResult?.info?.Title;
  if (typeof title !== "string") {
    return "";
  }
  return capCodePoints(title.trim(), 1_000).trim();
}

export async function extractPdfDocument(bytes, {
  getDocument,
  signal,
  onProgress,
} = {}) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("PDF bytes must be a Uint8Array");
  }
  if (typeof getDocument !== "function") {
    throw new TypeError("getDocument must be callable");
  }
  if (onProgress !== undefined && typeof onProgress !== "function") {
    throw new TypeError("onProgress must be callable");
  }
  if (signal !== undefined
    && (typeof signal?.aborted !== "boolean" || typeof signal?.addEventListener !== "function")) {
    throw new TypeError("signal must be an AbortSignal");
  }
  if (signal?.aborted) {
    throw abortError();
  }

  let loadingTask;
  let document;
  let cleanupPromise;
  let rejectForAbort;
  const abortPromise = signal
    ? new Promise((_, reject) => {
      rejectForAbort = reject;
    })
    : null;
  const onAbort = () => rejectForAbort?.(abortError());
  signal?.addEventListener("abort", onAbort, { once: true });

  const awaitWithAbort = (value) => abortPromise
    ? Promise.race([Promise.resolve(value), abortPromise])
    : Promise.resolve(value);
  const throwIfAborted = () => {
    if (signal?.aborted) {
      throw abortError();
    }
  };
  const cleanup = () => {
    if (!cleanupPromise) {
      cleanupPromise = (async () => {
        const resource = document && typeof document.destroy === "function"
          ? document
          : loadingTask;
        if (typeof resource?.destroy === "function") {
          try {
            await resource.destroy();
          } catch {
            // Cleanup must not expose PDF.js internals or replace the primary result.
          }
        }
      })();
    }
    return cleanupPromise;
  };

  try {
    loadingTask = getDocument({
      data: bytes.slice(),
      disableAutoFetch: true,
    });
    document = await awaitWithAbort(loadingTask?.promise);
    throwIfAborted();

    const pageCount = document?.numPages;
    if (!Number.isInteger(pageCount) || pageCount < 0) {
      throw new Error("Invalid PDF page count");
    }
    if (pageCount > PDF_TO_MARKDOWN_LIMITS.pages) {
      throw new PdfToMarkdownError("pdf_page_limit");
    }

    let title = "";
    if (typeof document.getMetadata === "function") {
      try {
        title = metadataTitle(await awaitWithAbort(document.getMetadata()));
        throwIfAborted();
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) {
          throw abortError();
        }
      }
    }

    const pages = [];
    let acceptedItems = 0;
    let acceptedTextCodeUnits = 0;
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      throwIfAborted();
      const pdfPage = await awaitWithAbort(document.getPage(pageNumber));
      throwIfAborted();
      const viewport = pdfPage.getViewport({ scale: 1 });
      if (!Number.isFinite(viewport?.width)
        || viewport.width <= 0
        || !Number.isFinite(viewport?.height)
        || viewport.height <= 0
        || !finiteMatrix(viewport?.transform)) {
        throw new Error("Invalid PDF page viewport");
      }

      const textContent = await awaitWithAbort(pdfPage.getTextContent());
      throwIfAborted();
      const items = [];
      for (const source of textContent?.items ?? []) {
        const item = normalizeItem(source, viewport.transform);
        if (!item) {
          continue;
        }

        acceptedItems += 1;
        if (acceptedItems > PDF_TO_MARKDOWN_LIMITS.textItems) {
          throw new PdfToMarkdownError("pdf_item_limit");
        }
        if (item.str.length
          > PDF_TO_MARKDOWN_LIMITS.sourceTextCodeUnits - acceptedTextCodeUnits) {
          throw new PdfToMarkdownError("pdf_text_limit");
        }
        acceptedTextCodeUnits += item.str.length;
        items.push(Object.freeze(item));
      }

      pages.push(Object.freeze({
        number: pageNumber,
        width: roundCoordinate(viewport.width),
        height: roundCoordinate(viewport.height),
        items: Object.freeze(items),
      }));
      onProgress?.(pageNumber, pageCount);
      throwIfAborted();
    }

    return Object.freeze({
      metadata: Object.freeze({ title }),
      pageCount,
      pages: Object.freeze(pages),
    });
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      throw abortError();
    }
    if (error instanceof PdfToMarkdownError) {
      throw error;
    }
    if (isPasswordError(error)) {
      throw new PdfToMarkdownError("password_pdf");
    }
    throw new PdfToMarkdownError("malformed_pdf");
  } finally {
    try {
      await cleanup();
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
    }
    throwIfAborted();
  }
}
