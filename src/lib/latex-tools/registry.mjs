const PUBLIC_TOOLS = Object.freeze([
  Object.freeze({
    id: "latex-flattener",
    label: "LaTeX Flattener",
    href: "/tools/",
    sameTab: false,
  }),
  Object.freeze({
    id: "change-marker",
    label: "Change Marker",
    href: "/tools/change-marker/",
    sameTab: false,
  }),
  Object.freeze({
    id: "pdf-to-markdown",
    label: "PDF to Markdown",
    href: "/tools/pdf-to-markdown/",
    sameTab: false,
  }),
  Object.freeze({
    id: "zoom-transcript-converter",
    label: "Zoom Transcript Converter",
    href: "/tools/zoom-transcript-converter/",
    sameTab: false,
  }),
]);

const DEFAULT_OVERLEAF_RELAY_ORIGIN = "https://pxxe6xdwu4dfrrug52sujlcea40ahxzh.lambda-url.us-east-1.on.aws/";

export const DEFAULT_OVERLEAF_RELAY_URL = `${DEFAULT_OVERLEAF_RELAY_ORIGIN}relay`;

const OVERLEAF_RELAY_URLS = new Set([DEFAULT_OVERLEAF_RELAY_URL]);

export function normalizeOverleafRelayUrl(value = "") {
  if (typeof value !== "string") return "";
  const candidate = value.trim();
  return OVERLEAF_RELAY_URLS.has(candidate) ? candidate : "";
}

export function buildTools() {
  return PUBLIC_TOOLS;
}
