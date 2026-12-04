export const CHANGE_LIMITS = Object.freeze({
  visibleAtoms: 100_000,
  myersOperations: 2_000_000,
  reviewChanges: 2_000,
  excerptCodePoints: 320,
  markedMainTexCodeUnits: 20_971_520,
  minorChangedWords: 12,
  minorChangedRatio: 0.35,
  minorSimilarity: 0.65,
});

export const CHANGE_COLORS = Object.freeze({
  minor: "0057B8",
  substantial: "8A1C7C",
});

export function changeMarkerDiagnostic(code, message = code) {
  const error = new Error(message);
  error.name = "LatexChangeMarkerError";
  error.code = code;
  return error;
}
