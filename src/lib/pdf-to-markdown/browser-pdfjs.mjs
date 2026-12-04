import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";

export async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  return pdfjs;
}
