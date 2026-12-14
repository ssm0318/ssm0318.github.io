export function showZipSelection(status, fileInput) {
  if (!status) return;
  const name = fileInput.files?.[0]?.name;
  status.textContent = name ? `Selected: ${name}` : "";
  status.hidden = !name;
}
