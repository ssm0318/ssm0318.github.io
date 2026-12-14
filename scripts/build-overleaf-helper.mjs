import { readFile, writeFile } from "node:fs/promises";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";

const extension = new URL("../extensions/overleaf-import/", import.meta.url);
const archive = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
for (const name of ["manifest.json", "background.mjs", "approve.html", "approve.mjs", "bridge.js", "download.mjs"]) {
  const bytes = await readFile(new URL(name, extension));
  await archive.add(name, new Uint8ArrayReader(bytes));
}
await writeFile(new URL("../public/overleaf-chrome-helper.zip", import.meta.url), await archive.close());
