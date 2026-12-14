import {
  readProjectArchive,
  writeEditableProjectArchive,
  writeOutputArchive,
} from "../latex-flattener/archive.mjs";
import { consolidateProject } from "../latex-flattener/consolidator.mjs";
import { LatexFlattenerDiagnostic } from "../latex-flattener/constants.mjs";
import { detectRootDocument } from "../latex-flattener/root-detector.mjs";
import { compareLatexDocuments } from "./compare.mjs";
import { changeMarkerDiagnostic } from "./constants.mjs";
import { createMarkedProject } from "./marked-project.mjs";
import { compatibleProjectStructure, createStructuredMarkedProject } from "./structured-project.mjs";

const SIDES = Object.freeze(["original", "revised"]);
const OVERRIDE_CATEGORIES = new Set(["minor", "substantial", "ignore"]);
const SAFE_MESSAGES = Object.freeze({
  comparison_atom_limit: "The project contains too many visible comparison items.",
  comparison_change_limit: "The comparison contains too many reviewable changes.",
  comparison_operation_limit: "The comparison exceeded its safe alignment limit.",
  invalid_change_override: "A change override was invalid.",
  invalid_color_mode: "The selected color mode was invalid.",
  invalid_root_choice: "The selected root document was invalid.",
  invalid_start_sources: "Both Original and Revised projects are required.",
  invalid_worker_message: "The worker request was invalid.",
  marked_main_tex_limit: "The marked main.tex would exceed the processing limit.",
  no_pending_root_choice: "There is no pending root-document choice.",
  no_review_ready: "There is no completed comparison to generate.",
  processing_failed: "The projects could not be processed.",
  root_not_found: "No usable LaTeX root document was found.",
});

function controllerDiagnostic(code) {
  return changeMarkerDiagnostic(code, SAFE_MESSAGES[code] ?? SAFE_MESSAGES.processing_failed);
}

function safeErrorCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return /^[a-z][a-z\d_]*$/u.test(code) ? code : "processing_failed";
}

function serializeError(error) {
  const known =
    error instanceof LatexFlattenerDiagnostic ||
    error?.name === "LatexChangeMarkerError";
  const code = known ? safeErrorCode(error) : "processing_failed";
  return Object.freeze({
    name:
      error instanceof LatexFlattenerDiagnostic
        ? "LatexFlattenerDiagnostic"
        : "LatexChangeMarkerError",
    code,
    message: SAFE_MESSAGES[code] ?? SAFE_MESSAGES.processing_failed,
  });
}

function markedFilename(value) {
  const withoutExtension = String(value || "project").replace(/\.zip$/iu, "");
  const normalized = withoutExtension
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^A-Za-z\d._-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[._-]+|[._-]+$/gu, "");
  return `${normalized || "project"}-marked.zip`;
}

function sourceProject(value, side) {
  if (!value || typeof value !== "object") {
    throw controllerDiagnostic("invalid_start_sources");
  }
  const blob = value.blob ?? value.source;
  if (blob === undefined || blob === null) {
    throw controllerDiagnostic("invalid_start_sources");
  }
  return {
    side,
    blob,
    name: typeof value.name === "string" ? value.name : `${side}.zip`,
    configuredRoot:
      typeof value.configuredRoot === "string" ? value.configuredRoot : "",
    archive: null,
    candidates: null,
    result: null,
    root: null,
    rootReason: null,
  };
}

function projectMetadata(project) {
  return Object.freeze({
    root: project.root,
    rootReason: project.rootReason,
    summary: project.result?.summary ?? Object.freeze({}),
    warnings: project.result?.warnings ?? Object.freeze([]),
  });
}

function labeledWarnings(label, warnings = []) {
  return warnings.map((warning) => {
    const record = warning && typeof warning === "object" ? warning : {};
    const detail =
      typeof record.message === "string" && record.message
        ? record.message
        : typeof record.code === "string" && record.code
          ? record.code
          : "Project warning";
    return Object.freeze({ ...record, message: `${label}: ${detail}` });
  });
}

function validatedOverrides(value, review) {
  const overrides = value === undefined ? new Map() : value;
  if (!(overrides instanceof Map)) {
    throw controllerDiagnostic("invalid_change_override");
  }
  const ids = new Set(review.changes.map(({ id }) => id));
  for (const [id, category] of overrides) {
    if (!ids.has(id) || !OVERRIDE_CATEGORIES.has(category)) {
      throw controllerDiagnostic("invalid_change_override");
    }
  }
  return new Map(overrides);
}

export function createChangeMarkerController({
  postMessage,
  readArchive = readProjectArchive,
  detectRoot = detectRootDocument,
  consolidate = consolidateProject,
  compare = compareLatexDocuments,
  createMarked = createMarkedProject,
  writeArchive = writeOutputArchive,
} = {}) {
  if (typeof postMessage !== "function") {
    throw new TypeError("createChangeMarkerController requires postMessage");
  }
  for (const dependency of [
    readArchive,
    detectRoot,
    consolidate,
    compare,
    createMarked,
    writeArchive,
  ]) {
    if (typeof dependency !== "function") {
      throw new TypeError("Change Marker controller dependencies must be functions");
    }
  }

  let generation = 0;
  let retained = null;

  function isCurrent(session) {
    return retained === session && generation === session.run;
  }

  function emit(message) {
    postMessage(message);
  }

  function progress(session, side, stage, phase, details = {}) {
    if (!isCurrent(session)) return;
    emit({ type: "progress", side, stage, phase, ...details });
  }

  function clearSession(session) {
    if (session && !isCurrent(session)) return;
    generation += 1;
    retained = null;
  }

  function fail(error, session = retained, side) {
    if (session) {
      if (!isCurrent(session)) return;
    } else if (retained !== null) {
      return;
    }
    clearSession(session);
    const safeSide = SIDES.includes(side) ? side : null;
    emit({
      type: "error",
      ...(safeSide ? { side: safeSide } : {}),
      error: serializeError(error),
    });
  }

  async function consolidateSide(session, project) {
    progress(session, project.side, "consolidation", "start");
    const result = await consolidate({
      archive: project.archive,
      root: project.root,
      omitMedia: session.omitMedia,
      trackLayout: true,
      trackSourceSpans: project.side === "revised",
      onProgress(event = {}) {
        const phase = typeof event.phase === "string" ? event.phase : "progress";
        progress(session, project.side, "consolidation", phase);
      },
    });
    if (!isCurrent(session)) return false;
    project.blob = null;
    if (project.side === "original") project.archive = null;
    project.result =
      project.side === "original"
        ? {
            mainTex: result.mainTex,
            summary: result.summary ?? Object.freeze({}),
            warnings: result.warnings ?? Object.freeze([]),
            sourceLayout: result.sourceLayout,
          }
        : result;
    progress(session, project.side, "consolidation", "complete");
    return true;
  }

  async function inspectSide(session, project) {
    progress(session, project.side, "inspection", "start");
    project.archive = await readArchive(project.blob);
    if (!isCurrent(session)) return false;
    progress(session, project.side, "inspection", "archive-ready", {
      entries: project.archive?.entries?.size ?? 0,
    });
    const rootResult = await detectRoot(
      project.archive,
      project.configuredRoot || undefined,
    );
    if (!isCurrent(session)) return false;
    if (!rootResult || rootResult.status === "error") {
      throw controllerDiagnostic("root_not_found");
    }
    if (rootResult.status === "choice") {
      project.candidates = Object.freeze([...(rootResult.candidates ?? [])]);
      session.pendingSide = project.side;
      emit({
        type: "root-choice",
        side: project.side,
        candidates: [...project.candidates],
      });
      return false;
    }
    if (rootResult.status !== "selected" || typeof rootResult.root !== "string") {
      throw controllerDiagnostic("root_not_found");
    }
    project.root = rootResult.root;
    project.rootReason = rootResult.reason ?? "detected";
    return consolidateSide(session, project);
  }

  async function analyze(session) {
    progress(session, undefined, "comparison", "start");
    const review = await compare(
      session.original.result.mainTex,
      session.revised.result.mainTex,
    );
    if (!isCurrent(session)) return;
    session.review = review;
    session.original.result.mainTex = null;
    session.canPreserveStructure = compatibleProjectStructure(session.original, session.revised);
    if (!session.canPreserveStructure) {
      session.revised.archive = null;
      session.revised.result = {
        ...session.revised.result,
        sourceSpans: null,
        mediaEdits: [],
      };
    }
    progress(session, undefined, "comparison", "complete", {
      changes: review.changes.length,
    });
    emit({
      type: "review-ready",
      changes: review.changes,
      stats: review.stats,
      warnings: review.warnings,
      canPreserveStructure: session.canPreserveStructure,
      original: projectMetadata(session.original),
      revised: projectMetadata(session.revised),
    });
  }

  async function continuePipeline(session) {
    if (!isCurrent(session)) return;
    session.activeSide = "original";
    if (!session.original.result) {
      if (!session.original.root) {
        const ready = await inspectSide(session, session.original);
        if (!ready) return;
      } else if (!(await consolidateSide(session, session.original))) {
        return;
      }
    }
    if (!isCurrent(session)) return;
    session.activeSide = "revised";
    if (!session.revised.result) {
      if (!session.revised.root) {
        const ready = await inspectSide(session, session.revised);
        if (!ready) return;
      } else if (!(await consolidateSide(session, session.revised))) {
        return;
      }
    }
    if (isCurrent(session)) {
      session.activeSide = null;
      await analyze(session);
    }
  }

  async function start(message) {
    generation += 1;
    const run = generation;
    retained = null;
    let session;
    try {
      session = {
        run,
        original: sourceProject(message.original, "original"),
        revised: sourceProject(message.revised, "revised"),
        omitMedia: message.omitMedia === true,
        review: null,
        activeSide: null,
        pendingSide: null,
        selectionPromise: null,
        generationPromise: null,
      };
      retained = session;
      await continuePipeline(session);
    } catch (error) {
      fail(error, session, session?.pendingSide ?? session?.activeSide ?? undefined);
    }
  }

  async function selectRoot(message) {
    const session = retained;
    if (!session) throw controllerDiagnostic("no_pending_root_choice");
    if (session.selectionPromise) return session.selectionPromise;
    if (!session.pendingSide) throw controllerDiagnostic("no_pending_root_choice");
    const side = session.pendingSide;
    const project = session[side];
    if (
      message.side !== side ||
      typeof message.root !== "string" ||
      !project.candidates?.includes(message.root)
    ) {
      throw controllerDiagnostic("invalid_root_choice");
    }
    const selection = (async () => {
      project.root = message.root;
      project.rootReason = "selected-by-user";
      project.candidates = null;
      session.pendingSide = null;
      await continuePipeline(session);
    })();
    session.selectionPromise = selection;
    try {
      await selection;
    } finally {
      if (isCurrent(session)) session.selectionPromise = null;
    }
  }

  async function generate(message) {
    const session = retained;
    if (!session?.review || !session.revised.result) {
      throw controllerDiagnostic("no_review_ready");
    }
    if (session.generationPromise) return session.generationPromise;
    const colorMode = message.colorMode ?? "two";
    if (colorMode !== "one" && colorMode !== "two") {
      throw controllerDiagnostic("invalid_color_mode");
    }
    const overrides = validatedOverrides(message.overrides, session.review);
    const wantsStructure = message.layout === "preserve";
    const task = (async () => {
      progress(session, "revised", "packaging", "start");
      const marked = await createMarked({
        revised: session.revised.result,
        review: session.review,
        overrides,
        colorMode,
        includeEdits: wantsStructure && session.canPreserveStructure,
      });
      if (!isCurrent(session)) return;
      const structured = wantsStructure && session.canPreserveStructure
        ? await createStructuredMarkedProject({
          revised: session.revised, marked, omitMedia: session.omitMedia,
        })
        : null;
      if (!isCurrent(session)) return;
      const archive = structured
        ? await writeEditableProjectArchive(structured, { atRoot: true })
        : await writeArchive(marked);
      if (!isCurrent(session)) return;
      progress(session, "revised", "packaging", "complete", {
        bytes: typeof archive?.size === "number" ? archive.size : 0,
      });
      const completion = {
        type: "complete",
        archive,
        layout: structured ? "preserve" : "flatten",
        filename: markedFilename(session.revised.name),
        original: projectMetadata(session.original),
        revised: projectMetadata(session.revised),
        summary: (structured ?? marked).summary,
        warnings: Object.freeze([
          ...labeledWarnings("Original", session.original.result?.warnings),
          ...labeledWarnings("Comparison", session.review.warnings),
          ...labeledWarnings("Revised", (structured ?? marked).warnings),
          ...(wantsStructure && !structured ? [{
            code: "structure_fallback",
            message: "Downloaded a flattened ZIP: the original layout could not be kept without losing or misplacing marks.",
          }] : []),
        ]),
      };
      emit(completion);
      clearSession(session);
    })();
    session.generationPromise = task;
    try {
      await task;
    } finally {
      if (isCurrent(session)) session.generationPromise = null;
    }
  }

  return Object.freeze({
    async handleMessage(message) {
      if (!message || typeof message !== "object") {
        fail(controllerDiagnostic("invalid_worker_message"), null);
        return;
      }
      if (message.type === "reset") {
        clearSession(retained);
        return;
      }
      if (message.type === "start") {
        await start(message);
        return;
      }
      if (message.type === "select-root") {
        const session = retained;
        try {
          await selectRoot(message);
        } catch (error) {
          fail(
            error,
            session,
            session?.pendingSide ?? session?.activeSide ?? undefined,
          );
        }
        return;
      }
      if (message.type === "generate") {
        const session = retained;
        try {
          await generate(message);
        } catch (error) {
          fail(error, session, "revised");
        }
        return;
      }
      fail(controllerDiagnostic("invalid_worker_message"), retained);
    },
  });
}
