export const LIMITS = Object.freeze({
  compressedBytes: 100 * 1024 * 1024,
  uncompressedBytes: 250 * 1024 * 1024,
  expansionRatio: 200,
  entries: 2500,
  inclusionDepth: 100,
  inclusionOccurrences: 10_000,
  sourceTextCodeUnits: 4 * 1024 * 1024,
  expandedTextCodeUnits: 16 * 1024 * 1024,
});

export class LatexFlattenerDiagnostic extends Error {
  constructor(code, detail, options) {
    super(detail === undefined ? code : `${code}: ${detail}`, options);
    this.name = "LatexFlattenerDiagnostic";
    this.code = code;
  }
}

export function diagnostic(code, detail, options) {
  return new LatexFlattenerDiagnostic(code, detail, options);
}

const UTF8_BYTES_PER_UTF16_CODE_UNIT = 3;
const STRIPPED_UTF8_BOM_BYTES = 3;

export function ensureSourceEntryTextSize(entry, owner) {
  // One BMP code point can take three UTF-8 bytes per UTF-16 code unit, and
  // TextDecoder may remove one leading three-byte BOM from the decoded text.
  const maximumPossibleBytes =
    LIMITS.sourceTextCodeUnits * UTF8_BYTES_PER_UTF16_CODE_UNIT +
    STRIPPED_UTF8_BOM_BYTES;
  if (entry?.uncompressedSize > maximumPossibleBytes) {
    throw diagnostic("source_text_size", owner);
  }
}

export function ensureSourceTextSize(text, owner) {
  if (text.length > LIMITS.sourceTextCodeUnits) {
    throw diagnostic("source_text_size", owner);
  }
}
