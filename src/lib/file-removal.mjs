export function createFileRemoveButton(createElement, filename, remove) {
  const button = createElement("button");
  button.type = "button";
  button.className = "tools-file-remove";
  button.textContent = "Remove";
  button.setAttribute("data-remove-file", "");
  button.setAttribute("aria-label", `Remove ${filename}`);
  button.addEventListener("click", remove);
  return button;
}

export function focusAfterFileRemoval(ledger, index, fileInput) {
  const row = ledger.children[Math.min(index, ledger.children.length - 1)];
  const target = row?.querySelector("[data-remove-file]") ?? fileInput;
  target.focus();
}
