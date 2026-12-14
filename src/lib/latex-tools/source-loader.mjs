import { LIMITS } from "../latex-flattener/constants.mjs";

const ZIP_TYPES = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/octet-stream",
  "",
]);
const PUBLIC_LINK_HELP =
  "Paste a public Overleaf view link (/read/…) or a share link (/project/…/share#…) that opens without signing in. You can also upload a source ZIP.";
export const OVERLEAF_BROWSER_DOWNLOAD_HELP =
  "Open this link in Overleaf, sign in or accept the invitation if prompted, then choose File → Download as source (.zip) and upload the ZIP here.";
const RELAY_FAILURE_MESSAGES = Object.freeze({
  invalid_request:
    "Link import could not read the request. Download the project's source ZIP from Overleaf and upload it here.",
  invalid_overleaf_url:
    "That is not a supported Overleaf link. Check the full view or share link, including the part after #, or upload the project's source ZIP.",
  guest_access_unavailable:
    "Overleaf did not allow a guest to download this project. Paste a view link that works without signing in, or open the project in Overleaf and upload its source ZIP.",
  method_not_allowed:
    "Link import is unavailable on this deployment. Download the project's source ZIP from Overleaf and upload it here.",
  origin_forbidden:
    "Link import is not allowed from this site. Download the project's source ZIP from Overleaf and upload it here.",
  source_too_large:
    "The Overleaf source is over the processing limit. Download and reduce the source ZIP, then upload it here.",
  unsupported_media_type:
    "Link import could not send a supported request. Download the project's source ZIP from Overleaf and upload it here.",
  upstream_failure:
    "Overleaf could not provide this public project right now. Download its source ZIP from Overleaf and upload it here.",
});
const encoder = new TextEncoder();

export class SafeRelayImportError extends Error {
  constructor(message) {
    super(message);
    this.name = "SafeRelayImportError";
  }
}

export function classifyOverleafLink(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    !["www.overleaf.com", "overleaf.com"].includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.search
  ) {
    return null;
  }
  const hasShareHash = /^#[A-Za-z\d_-]{4,256}$/u.test(url.hash);
  let kind;
  if (/^\/read\/[A-Za-z\d_-]{6,128}\/?$/u.test(url.pathname) && hasShareHash) {
    kind = "anonymous";
  } else if (/^\/project\/[a-f\d]{24}\/share\/?$/iu.test(url.pathname) && /^#[A-Za-z\d_-]{16,256}$/u.test(url.hash)) {
    kind = "guest";
  } else if (
    /^\/project\/[a-f\d]{24}\/?$/iu.test(url.pathname) ||
    (/^\/\d{6,}[a-z]{6,}\/?$/iu.test(url.pathname) && (!url.hash || hasShareHash))
  ) {
    kind = "browser";
  } else {
    return null;
  }
  url.hostname = "www.overleaf.com";
  return { kind, url: url.href };
}

export function normalizePublicOverleafViewUrl(value) {
  const link = classifyOverleafLink(value);
  return link && link.kind !== "browser" ? link.url : null;
}

function safeHeaderFilename(value) {
  if (!value) return "";
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^A-Za-z\d._ -]+/gu, "")
    .trim()
    .slice(0, 120);
}

function dispositionFilename(value) {
  if (!value) return "";
  const match = /filename\*?=(?:UTF-8''|["'])?([^"';\r\n]+)/iu.exec(value);
  if (!match) return "";
  try {
    return safeHeaderFilename(decodeURIComponent(match[1].trim()));
  } catch {
    return safeHeaderFilename(match[1].trim());
  }
}

export async function assertZipBlob(blob) {
  if (!(blob instanceof Blob) || blob.size === 0) {
    throw new Error("The source archive was empty.");
  }
  if (blob.size > LIMITS.compressedBytes) {
    throw new Error("The source archive is larger than the 100 MiB processing limit.");
  }
  const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const valid =
    signature[0] === 0x50 &&
    signature[1] === 0x4b &&
    ((signature[2] === 0x03 && signature[3] === 0x04) ||
      (signature[2] === 0x05 && signature[3] === 0x06) ||
      (signature[2] === 0x07 && signature[3] === 0x08));
  if (!valid) throw new Error("The selected source is not a valid ZIP archive.");
}

export function relayFailureMessage(payload, _status) {
  const code = payload?.error?.code;
  return (
    RELAY_FAILURE_MESSAGES[code] ??
    "Link import is unavailable right now. Download the project's source ZIP from Overleaf and upload it here."
  );
}

function relayDeclaredSize(headers) {
  const values = [
    headers.get("x-source-size"),
    headers.get("content-length"),
  ].filter((value) => value !== null);
  if (values.length === 0) return null;

  const sizes = values.map((value) => {
    if (!/^\d+$/u.test(value)) return null;
    const size = Number(value);
    return Number.isSafeInteger(size) ? size : null;
  });
  if (sizes.some((size) => size === null) || new Set(sizes).size !== 1) {
    throw new SafeRelayImportError(
      "Link import returned an invalid ZIP size. Download the project's source ZIP from Overleaf and upload it here.",
    );
  }
  const [size] = sizes;
  if (size > LIMITS.compressedBytes) {
    throw new SafeRelayImportError(RELAY_FAILURE_MESSAGES.source_too_large);
  }
  return size;
}

async function sourceMetadataFromRelayResponse(response, signal, onMetadata) {
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new SafeRelayImportError(relayFailureMessage(payload, response.status));
  }
  let declaredSize;
  try {
    const contentType = (response.headers.get("content-type") || "")
      .split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (!ZIP_TYPES.has(contentType)) {
      throw new SafeRelayImportError(
        "Link import returned an unexpected response. Download the project's source ZIP from Overleaf and upload it here.",
      );
    }
    declaredSize = relayDeclaredSize(response.headers);
    if (typeof onMetadata === "function") {
      await onMetadata(Object.freeze({ declaredSize }));
      signal?.throwIfAborted();
    }
  } catch (error) {
    try {
      await response.body?.cancel(error);
    } catch {
      // Preserve the validation, reservation, or abort reason. Cancellation is
      // best-effort when a non-standard fetch implementation locks the body.
    }
    throw error;
  }

  return {
    declaredSize,
    name:
      safeHeaderFilename(response.headers.get("x-project-name")) ||
      dispositionFilename(response.headers.get("content-disposition")) ||
      "overleaf-project.zip",
    configuredRoot: (
      response.headers.get("x-project-root") ||
      response.headers.get("x-configured-root") ||
      ""
    ).slice(0, 512),
  };
}

async function requestOverleafRelay({
  cryptoImpl,
  relayUrl,
  value,
  signal,
  fetchImpl,
}) {
  const link = classifyOverleafLink(value);
  if (!link) throw new SafeRelayImportError(PUBLIC_LINK_HELP);
  if (link.kind === "browser") {
    throw new SafeRelayImportError(OVERLEAF_BROWSER_DOWNLOAD_HELP);
  }
  const { url } = link;

  try {
    signal?.throwIfAborted();
    const body = JSON.stringify({ url });
    if (!cryptoImpl?.subtle) throw new TypeError("Web Crypto is unavailable");
    const digest = await cryptoImpl.subtle.digest("SHA-256", encoder.encode(body));
    signal?.throwIfAborted();
    const bodyHash = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const response = await fetchImpl(relayUrl, {
      method: "POST",
      headers: {
        Accept: "application/zip",
        "Content-Type": "application/json",
        "X-Amz-Content-Sha256": bodyHash,
      },
      body,
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal,
    });
    signal?.throwIfAborted();
    return response;
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new SafeRelayImportError(relayFailureMessage(null, 0));
  }
}

export async function openOverleafSourceResponse({
  cryptoImpl = globalThis.crypto,
  relayUrl,
  value,
  signal,
  onMetadata,
  fetchImpl = globalThis.fetch,
}) {
  const response = await requestOverleafRelay({
    cryptoImpl,
    relayUrl,
    value,
    signal,
    fetchImpl,
  });
  const metadata = await sourceMetadataFromRelayResponse(response, signal, onMetadata);
  const inputType = classifyOverleafLink(value)?.kind === "guest" ? "Overleaf guest share link" : "Public Overleaf view link";
  return { response, ...metadata, inputType };
}

export async function loadOverleafSource({
  cryptoImpl = globalThis.crypto,
  relayUrl,
  value,
  signal,
  onMetadata,
  fetchImpl = globalThis.fetch,
}) {
  const { response, ...metadata } = await openOverleafSourceResponse({
    cryptoImpl,
    relayUrl,
    value,
    signal,
    onMetadata,
    fetchImpl,
  });

  let blob;
  try {
    blob = await response.blob();
    signal?.throwIfAborted();
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new SafeRelayImportError(relayFailureMessage(null, 0));
  }
  if (metadata.declaredSize !== null && blob.size !== metadata.declaredSize) {
    throw new SafeRelayImportError(
      "Link import returned an invalid ZIP size. Download the project's source ZIP from Overleaf and upload it here.",
    );
  }
  await assertZipBlob(blob);

  return {
    blob,
    ...metadata,
  };
}
