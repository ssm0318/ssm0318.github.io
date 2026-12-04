import { diagnostic } from "./constants.mjs";

function normalizeSeparators(value) {
  if (typeof value !== "string") {
    throw diagnostic("unsafe_archive_path", String(value));
  }

  const normalized = value.replaceAll("\\", "/");
  if (/^(?:\/|[A-Za-z]:)/.test(normalized) || normalized.includes("\0")) {
    throw diagnostic("unsafe_archive_path", value);
  }
  return normalized;
}

export function normalizeArchivePath(value) {
  const normalized = normalizeSeparators(value);
  const parts = [];

  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw diagnostic("unsafe_archive_path", value);
      parts.pop();
    } else {
      parts.push(part);
    }
  }

  return parts.join("/");
}

export function resolveArchivePath(reference, context = "") {
  const normalizedReference = normalizeSeparators(reference);
  const contextIsDirectory =
    typeof context === "string" && context.replaceAll("\\", "/").endsWith("/");
  const normalizedContext = normalizeArchivePath(context);
  const contextParts = normalizedContext ? normalizedContext.split("/") : [];

  if (!contextIsDirectory) contextParts.pop();

  return normalizeArchivePath([...contextParts, normalizedReference].join("/"));
}
