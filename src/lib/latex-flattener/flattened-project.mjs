import { consolidateProject } from "./consolidator.mjs";

/** Convert the shared consolidation result into the named project ZIP format. */
export async function packageFlattenedProject({ archive, root, omitMedia, mainFilename, onProgress }) {
  const result = await consolidateProject({ archive, root, omitMedia, onProgress });
  const outputRoot = mainFilename || result.summary.root.split("/").at(-1);
  const encoder = new TextEncoder();
  const files = new Map([
    [outputRoot, encoder.encode(result.mainTex)],
    ["references.bib", encoder.encode(result.referencesBib)],
    ...result.attachments,
  ]);
  const omittedFiles = [...new Set(result.warnings
    .filter(({ code }) => code === "media_omitted")
    .map(({ reference }) => reference))];
  return {
    files,
    summary: {
      root: outputRoot,
      sourceFiles: [outputRoot],
      sourceFileCount: 1,
      bibliographyFiles: ["references.bib"],
      bibliographyFileCount: 1,
      attachmentFiles: result.summary.attachmentFiles,
      attachmentsIncluded: result.summary.attachmentsIncluded,
      attachmentsOmitted: omittedFiles.length,
      omittedFiles,
      totalFileCount: files.size,
    },
    warnings: result.warnings,
  };
}
