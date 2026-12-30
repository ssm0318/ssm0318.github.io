export function showZipSelection(status, fileInput, removeButton) {
  const name = fileInput.files?.[0]?.name;
  if (status) {
    status.textContent = name ? `Selected: ${name}` : "";
    status.hidden = !name;
  }
  if (removeButton) {
    removeButton.parentElement.hidden = !name;
    removeButton.hidden = !name;
    removeButton.setAttribute("aria-label", name ? `Remove ${name}` : "Remove");
  }
}

export function bindZipRemoval(removeButton, fileInput) {
  removeButton?.addEventListener("click", () => {
    if (fileInput.disabled || !fileInput.files?.length) return;
    fileInput.value = "";
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.focus();
  });
}
