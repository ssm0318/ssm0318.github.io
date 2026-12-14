import {
  readProjectArchive,
  writeEditableProjectArchive,
} from "./archive.mjs";
import { packageEditableProject } from "./editable-project.mjs";
import { packageFlattenedProject } from "./flattened-project.mjs";
import { diagnostic, LatexFlattenerDiagnostic } from "./constants.mjs";
import { detectRootDocument } from "./root-detector.mjs";

function outputStem(value) {
  const withoutExtension = String(value ?? "").trim().replace(/\.zip$/iu, "");
  const normalized = withoutExtension
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^A-Za-z\d._-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[._-]+|[._-]+$/gu, "");
  return normalized;
}

function outputProjectTitle(outputTitle, sourceName) {
  const explicitTitle = outputStem(outputTitle);
  if (explicitTitle) return explicitTitle;

  return outputStem(sourceName) || "project";
}

function serializeError(error) {
  const known = error instanceof LatexFlattenerDiagnostic;
  return {
    name: known ? error.name : "LatexFlattenerDiagnostic",
    code: known ? error.code : "processing_failed",
    message: known ? error.message : "processing_failed: The project could not be processed.",
  };
}

export function createProcessorController({
  postMessage,
  readArchive = readProjectArchive,
  detectRoot = detectRootDocument,
  packageProject = packageEditableProject,
  writeArchive = writeEditableProjectArchive,
} = {}) {
  if (typeof postMessage !== "function") {
    throw new TypeError("createProcessorController requires postMessage");
  }

  let pending = null;
  let generation = 0;
  let rootCompletionRun = null;

  const emit = (message) => postMessage(message);
  const progress = (run, stage, phase, details = {}) => {
    if (run !== generation) return;
    emit({ type: "progress", stage, phase, ...details });
  };

  function emitError(error, run = generation) {
    if (run !== generation) return;
    generation += 1;
    pending = null;
    rootCompletionRun = null;
    emit({ type: "error", error: serializeError(error) });
  }

  async function complete(pendingProject, root, rootReason, run) {
    const flatten = pendingProject.outputMode === "flatten";
    const folderName = outputProjectTitle(pendingProject.outputTitle, pendingProject.name);
    const explicitTitle = outputStem(pendingProject.outputTitle);
    const mainFilename = pendingProject.renameMain && explicitTitle ? `${explicitTitle}.tex` : undefined;
    progress(run, flatten ? "consolidation" : "collection", "start", { root });
    const buildProject = flatten ? packageFlattenedProject : packageProject;
    const result = await buildProject({
      archive: pendingProject.archive,
      root,
      omitMedia: pendingProject.omitMedia,
      mainFilename,
      onProgress(event) {
        if (run !== generation) return;
        emit({ type: "progress", ...event });
      },
    });
    if (run !== generation) return;

    progress(run, "packaging", "start");
    const archive = await writeArchive(result, { folderName, includeAttachmentsDirectory: flatten });
    if (run !== generation) return;
    progress(run, "packaging", "complete", { bytes: archive.size });

    emit({
      type: "complete",
      archive,
      filename: `${folderName}.zip`,
      rootReason,
      summary: { ...result.summary, outputFolder: folderName },
      warnings: pendingProject.renameMain && !mainFilename
        ? [...result.warnings, { message: "The main file kept its original name because no usable project title was entered." }]
        : result.warnings,
    });
  }

  async function process(message, run) {
    progress(run, "inspection", "start");
    const archive = await readArchive(message.source);
    if (run !== generation) return;
    progress(run, "inspection", "archive-ready", { entries: archive.entries.size });

    const rootResult = await detectRoot(archive, message.configuredRoot || undefined);
    if (run !== generation) return;
    if (rootResult.status === "error") {
      throw diagnostic("root_not_found", "No usable LaTeX root document was found.");
    }

    const project = {
      archive,
      name: message.name,
      outputTitle: message.outputTitle,
      outputMode: message.outputMode,
      renameMain: Boolean(message.renameMain),
      omitMedia: Boolean(message.omitMedia),
    };
    if (rootResult.status === "choice") {
      pending = { ...project, candidates: [...rootResult.candidates], run };
      emit({ type: "root-choice", candidates: [...rootResult.candidates] });
      return;
    }

    await complete(project, rootResult.root, rootResult.reason, run);
  }

  async function selectRoot(message) {
    if (!pending) {
      if (rootCompletionRun === generation) return;
      throw diagnostic("no_pending_root_choice");
    }
    const root = typeof message.root === "string" ? message.root : "";
    if (!pending.candidates.includes(root)) {
      throw diagnostic("invalid_root_choice", root);
    }
    const selected = pending;
    pending = null;
    rootCompletionRun = selected.run;
    try {
      await complete(selected, root, "selected-by-user", selected.run);
    } finally {
      if (rootCompletionRun === selected.run) rootCompletionRun = null;
    }
  }

  return Object.freeze({
    async handleMessage(message) {
      if (!message || typeof message !== "object") {
        emitError(diagnostic("invalid_worker_message"));
        return;
      }
      if (message.type === "reset") {
        generation += 1;
        pending = null;
        rootCompletionRun = null;
        return;
      }
      if (message.type === "process") {
        generation += 1;
        const run = generation;
        pending = null;
        rootCompletionRun = null;
        try {
          await process(message, run);
        } catch (error) {
          emitError(error, run);
        }
        return;
      }
      if (message.type === "select-root") {
        const run = pending?.run ?? generation;
        try {
          await selectRoot(message);
        } catch (error) {
          emitError(error, run);
        }
        return;
      }
      emitError(diagnostic("invalid_worker_message", String(message.type ?? "")));
    },
  });
}

const isWorkerRuntime =
  typeof WorkerGlobalScope !== "undefined" &&
  globalThis instanceof WorkerGlobalScope &&
  typeof globalThis.addEventListener === "function";

if (isWorkerRuntime) {
  const controller = createProcessorController({
    postMessage(message) {
      globalThis.postMessage(message);
    },
  });
  globalThis.addEventListener("message", (event) => {
    void controller.handleMessage(event.data);
  });
}
