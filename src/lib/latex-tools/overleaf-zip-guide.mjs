import { classifyOverleafLink } from "./source-loader.mjs";

export function attachOverleafZipGuide(container, input, { relayUrl, open = globalThis.open } = {}) {
  const guide = container.querySelector("[data-overleaf-zip-guide]");
  const button = guide?.querySelector("[data-open-overleaf]");
  const linkForBrowser = () => {
    const link = classifyOverleafLink(input.value);
    return link && (link.kind === "browser" || !relayUrl) ? link : null;
  };
  function update() {
    const link = linkForBrowser();
    if (guide) guide.hidden = !link;
    return Boolean(link);
  }
  button?.addEventListener("click", () => {
    const link = linkForBrowser();
    if (link) open?.call(globalThis, link.url, "_blank", "noopener,noreferrer");
  });
  input.addEventListener("input", update);
  update();
  return {
    update,
    focus() {
      button?.focus();
    },
  };
}
