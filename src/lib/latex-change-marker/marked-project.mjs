import { applyChangeMarkup } from "./markup.mjs";

export function createMarkedProject({
  revised,
  review,
  overrides = new Map(),
  colorMode = "two",
  includeEdits = false,
} = {}) {
  if (
    !revised ||
    typeof revised.mainTex !== "string" ||
    typeof revised.referencesBib !== "string" ||
    !(revised.attachments instanceof Map) ||
    !review ||
    !Array.isArray(review.changes)
  ) {
    throw new TypeError("A consolidated revised project and review are required");
  }

  const markup = applyChangeMarkup({
    mainTex: revised.mainTex,
    changes: review.changes,
    overrides,
    colorMode,
    includeEdits,
  });
  return Object.freeze({
    mainTex: markup.mainTex,
    referencesBib: revised.referencesBib,
    attachments: revised.attachments,
    summary: Object.freeze({
      ...(revised.summary ?? {}),
      changeMarker: markup.summary,
    }),
    warnings: Object.freeze([...(revised.warnings ?? []), ...markup.warnings]),
    ...(includeEdits ? { editPlan: markup.editPlan } : {}),
  });
}
