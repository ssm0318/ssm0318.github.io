import assert from "node:assert/strict";
import test from "node:test";

import {
  createTranscriptCharacterBudget,
  decodeTranscriptBytes,
  validateTranscriptFiles,
} from "../../src/lib/zoom-transcript-converter/decode.mjs";
import { TRANSCRIPT_LIMITS } from "../../src/lib/zoom-transcript-converter/constants.mjs";
import { bytes, file, textBytes } from "./fixtures.mjs";

test("validator accepts VTT and TXT names without regard to case", () => {
  assert.deepEqual(validateTranscriptFiles([
    file("P12.VTT", 0),
    file("notes.TxT", TRANSCRIPT_LIMITS.fileBytes),
  ]), { files: 2, bytes: TRANSCRIPT_LIMITS.fileBytes });
});

test("validator accepts exactly 100 files and the aggregate byte boundary", () => {
  const files = Array.from(
    { length: TRANSCRIPT_LIMITS.files },
    (_, index) => file(`${index}.TXT`, TRANSCRIPT_LIMITS.batchBytes / TRANSCRIPT_LIMITS.files),
  );
  assert.deepEqual(validateTranscriptFiles(files), {
    files: TRANSCRIPT_LIMITS.files,
    bytes: TRANSCRIPT_LIMITS.batchBytes,
  });
});

test("validator rejects unsupported names and count and byte limit overages", () => {
  assert.throws(() => validateTranscriptFiles([file("audio.srt", 10)]), { code: "unsupported_extension" });
  assert.throws(() => validateTranscriptFiles(Array.from({ length: TRANSCRIPT_LIMITS.files + 1 }, (_, index) => file(`${index}.txt`, 1))), { code: "file_count_limit" });
  assert.throws(() => validateTranscriptFiles([file("too-big.txt", TRANSCRIPT_LIMITS.fileBytes + 1)]), { code: "file_size_limit" });
  const batchAtLimit = Array.from(
    { length: TRANSCRIPT_LIMITS.batchBytes / TRANSCRIPT_LIMITS.fileBytes },
    (_, index) => file(`${index}.txt`, TRANSCRIPT_LIMITS.fileBytes),
  );
  assert.throws(() => validateTranscriptFiles([...batchAtLimit, file("next.txt", 1)]), { code: "batch_size_limit" });
});

test("decoder honors a UTF-8 BOM and valid UTF-8", () => {
  const bom = decodeTranscriptBytes(bytes(0xef, 0xbb, 0xbf, ...textBytes("Hello ✓")), { filename: "P12.txt" });
  assert.equal(bom.text, "Hello ✓");
  assert.equal(bom.encoding, "utf-8");
  assert.deepEqual(bom.warnings, []);
});

test("Windows-1252 fallback is explicit", () => {
  const result = decodeTranscriptBytes(bytes(0x93, 0x48, 0x69, 0x94), { filename: "P12.txt" });
  assert.equal(result.text, "“Hi”");
  assert.equal(result.encoding, "windows-1252");
  assert.equal(result.warnings.length, 1);
});

test("decoder strips NUL and XML-invalid control characters", () => {
  const result = decodeTranscriptBytes(textBytes("A\0B\u0001C\tD\nE\rF"), { filename: "P12.txt" });
  assert.equal(result.text, "ABC\tD\nE\rF");
});

test("decoder rejects empty, binary-looking, and overlong content", () => {
  assert.throws(() => decodeTranscriptBytes(bytes(), { filename: "empty.txt" }), { code: "empty_content" });
  assert.throws(() => decodeTranscriptBytes(bytes(0, 0, 0, 0, 0, 0, 0, 0), { filename: "binary_content" }), { code: "binary_content" });
  assert.throws(() => decodeTranscriptBytes(textBytes("x".repeat(TRANSCRIPT_LIMITS.fileCodeUnits + 1)), { filename: "long.txt" }), { code: "character_limit" });
});

test("decoder enforces its own byte and character caps at exact boundaries", () => {
  const byteBoundaryText = `${"€".repeat(Math.floor((TRANSCRIPT_LIMITS.fileBytes - 1) / 3))}x`;
  const byteBoundary = textBytes(byteBoundaryText);
  assert.equal(byteBoundary.length, TRANSCRIPT_LIMITS.fileBytes);
  assert.equal(decodeTranscriptBytes(byteBoundary, { filename: "at-byte-limit.txt" }).text.length, byteBoundaryText.length);
  assert.throws(() => decodeTranscriptBytes(textBytes(`${"€".repeat(Math.floor((TRANSCRIPT_LIMITS.fileBytes + 1) / 3))}xx`), { filename: "over-byte-limit.txt" }), { code: "file_size_limit" });

  const characterBoundary = textBytes("x".repeat(TRANSCRIPT_LIMITS.fileCodeUnits));
  assert.equal(decodeTranscriptBytes(characterBoundary, { filename: "at-character-limit.txt" }).text.length, TRANSCRIPT_LIMITS.fileCodeUnits);
  assert.throws(() => decodeTranscriptBytes(textBytes("x".repeat(TRANSCRIPT_LIMITS.fileCodeUnits + 1)), {
    filename: "override-cannot-bypass.txt",
    maxCharacters: TRANSCRIPT_LIMITS.fileCodeUnits + 1,
  }), { code: "character_limit" });
});

test("decoder consumes an explicit aggregate character budget at its boundary", () => {
  const budget = createTranscriptCharacterBudget();
  const atFileLimit = textBytes("x".repeat(TRANSCRIPT_LIMITS.fileCodeUnits));
  for (let index = 0; index < TRANSCRIPT_LIMITS.batchCodeUnits / TRANSCRIPT_LIMITS.fileCodeUnits; index += 1) {
    decodeTranscriptBytes(atFileLimit, { filename: `P${index}.txt`, characterBudget: budget });
  }
  assert.equal(budget.remainingCodeUnits, 0);
  assert.throws(() => decodeTranscriptBytes(textBytes("x"), {
    filename: "P5.txt",
    characterBudget: budget,
  }), { code: "batch_character_limit" });
});
