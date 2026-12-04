import assert from "node:assert/strict";
import test from "node:test";

import {
  extractParticipantId,
  normalizeTurns,
  parsePreservedNames,
} from "../../src/lib/zoom-transcript-converter/normalize.mjs";

test("extracts only bounded case-insensitive participant IDs", () => {
  assert.equal(extractParticipantId("group-p001-notes.VTT"), "P001");
  assert.equal(extractParticipantId("alphaP12.txt"), "");
  assert.equal(extractParticipantId("P12x.txt"), "");
});

test("parses editable preserved names from commas and new lines", () => {
  assert.deepEqual(parsePreservedNames(" JaeWon Kim,\nThea   Klein-Balajee\n\n"), ["JaeWon Kim", "Thea Klein-Balajee"]);
});

test("replaces nonpreserved speakers with the participant ID and retains Transcript", () => {
  const result = normalizeTurns([
    { speaker: "Alice", statement: "Hello.", startTime: "00:00:02" },
    { speaker: "JaeWon Kim", statement: "Welcome.", startTime: "00:00:03" },
    { speaker: "Transcript", statement: "Unlabeled.", startTime: "" },
  ], {
    filename: "meeting-p12.txt",
    replaceParticipantNames: true,
    preservedNames: "JaeWon Kim",
    mergeConsecutive: false,
  });
  assert.equal(result.participantId, "P12");
  assert.deepEqual(result.turns, [
    { speaker: "P12", statement: "Hello.", startTime: "00:00:02" },
    { speaker: "JaeWon Kim", statement: "Welcome.", startTime: "00:00:03" },
    { speaker: "Transcript", statement: "Unlabeled.", startTime: "" },
  ]);
});

test("preserves both default names while anonymizing other speakers", () => {
  const result = normalizeTurns([
    { speaker: "JaeWon Kim", statement: "Host", startTime: "" },
    { speaker: "Thea Klein-Balajee", statement: "Co-host", startTime: "" },
    { speaker: "Alice", statement: "Participant", startTime: "" },
  ], { filename: "P15.txt", mergeConsecutive: false });
  assert.deepEqual(result.turns.map((turn) => turn.speaker), ["JaeWon Kim", "Thea Klein-Balajee", "P15"]);
});

test("warns and retains original speaker names when the filename has no participant ID", () => {
  const result = normalizeTurns([{ speaker: "Alice", statement: "Hello", startTime: "" }], {
    filename: "meeting.txt",
    replaceParticipantNames: true,
  });
  assert.equal(result.participantId, "");
  assert.equal(result.turns[0].speaker, "Alice");
  assert.equal(result.warnings.length, 1);
});

test("compares speakers case-insensitively, keeps the first display spelling, and keeps the earliest timestamp", () => {
  const result = normalizeTurns([
    { speaker: "  Alice  Smith ", statement: "First.", startTime: "00:00:05" },
    { speaker: "alice smith", statement: "Second!", startTime: "00:00:01" },
  ], { mergeConsecutive: true });
  assert.deepEqual(result.turns, [
    { speaker: "Alice Smith", statement: "First. Second!", startTime: "00:00:01" },
  ]);
});

test("merges different original speakers after anonymization with a one-space join", () => {
  const result = normalizeTurns([
    { speaker: "Alice", statement: "No invented punctuation", startTime: "00:00:02" },
    { speaker: "Bob", statement: "still none", startTime: "00:00:03" },
  ], {
    filename: "P4 interview.txt",
    replaceParticipantNames: true,
    mergeConsecutive: true,
  });
  assert.deepEqual(result.turns, [
    { speaker: "P4", statement: "No invented punctuation still none", startTime: "00:00:02" },
  ]);
});

test("selects the earliest timestamp numerically across long hours and millisecond separators", () => {
  const result = normalizeTurns([
    { speaker: "Alice", statement: "Late", startTime: "100:00:00.001" },
    { speaker: "alice", statement: "Earlier", startTime: "99:59:59,900" },
  ], { mergeConsecutive: true });
  assert.equal(result.turns[0].startTime, "99:59:59,900");
});
