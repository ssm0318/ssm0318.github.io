import assert from "node:assert/strict";
import test from "node:test";

import { parsePlainText } from "../../src/lib/zoom-transcript-converter/parse-text.mjs";
import { normalizeTurns } from "../../src/lib/zoom-transcript-converter/normalize.mjs";

test("parses a speaker prefix and its continuation lines", () => {
  const parsed = parsePlainText("Alice: First line\nsecond line\n\nBob: Reply");
  assert.deepEqual(parsed.turns, [
    { speaker: "Alice", statement: "First line second line", startTime: "" },
    { speaker: "Bob", statement: "Reply", startTime: "" },
  ]);
});

test("recognizes international and punctuated display names for filename anonymization", () => {
  const parsed = parsePlainText(`李明: First

Alice Johnson (Host): Second

Dr Jane van Doe: Third`);
  assert.deepEqual(parsed.turns.map((turn) => turn.speaker), ["李明", "Alice Johnson (Host)", "Dr Jane van Doe"]);
  const normalized = normalizeTurns(parsed.turns, {
    filename: "interview_P73.txt",
    replaceParticipantNames: true,
    mergeConsecutive: false,
    preservedNames: [],
  });
  assert.deepEqual(normalized.turns.map((turn) => turn.speaker), ["P73", "P73", "P73"]);
});

test("recognizes common comma and pronoun display labels", () => {
  const parsed = parsePlainText("Doe, Jane (she/her): Present\n\nResearch & Design: Ready");
  assert.deepEqual(parsed.turns.map((turn) => turn.speaker), ["Doe, Jane (she/her)", "Research & Design"]);
});

test("accepts a one-character speaker statement", () => {
  const parsed = parsePlainText("Alice: X");
  assert.deepEqual(parsed.turns, [
    { speaker: "Alice", statement: "X", startTime: "" },
  ]);
});

test("restricts numbered labels to explicit speaker roles", () => {
  const parsed = parsePlainText("Guest 1: Hello\n\nParticipant 12: Hi\n\nSpeaker 3: Welcome\n\nPanelist 4: Reply\n\nQuestion 1: What changed?\n\nChapter 2: Results\n\nStep 3: Continue\n\n123: remains content");
  assert.deepEqual(parsed.turns, [
    { speaker: "Guest 1", statement: "Hello", startTime: "" },
    { speaker: "Participant 12", statement: "Hi", startTime: "" },
    { speaker: "Speaker 3", statement: "Welcome", startTime: "" },
    { speaker: "Panelist 4", statement: "Reply", startTime: "" },
    { speaker: "Transcript", statement: "Question 1: What changed?", startTime: "" },
    { speaker: "Transcript", statement: "Chapter 2: Results", startTime: "" },
    { speaker: "Transcript", statement: "Step 3: Continue", startTime: "" },
    { speaker: "Transcript", statement: "123: remains content", startTime: "" },
  ]);
});

test("parses bracketed and unbracketed timestamps before speaker prefixes", () => {
  const parsed = parsePlainText("[01:02:03] Alice: Bracketed\n\n04:05:06 Bob: Unbracketed");
  assert.deepEqual(parsed.turns, [
    { speaker: "Alice", statement: "Bracketed", startTime: "01:02:03" },
    { speaker: "Bob", statement: "Unbracketed", startTime: "04:05:06" },
  ]);
});

test("parses a speaker and timestamp header followed by a body", () => {
  const parsed = parsePlainText("Thea Klein-Balajee 01:02:03\nA paragraph body\nwith continuation.");
  assert.deepEqual(parsed.turns, [
    { speaker: "Thea Klein-Balajee", statement: "A paragraph body with continuation.", startTime: "01:02:03" },
  ]);
});

test("preserves each unstructured paragraph as Transcript", () => {
  const parsed = parsePlainText("First unstructured paragraph.\nStill here.\n\nSecond paragraph: keeps its prose colon.");
  assert.deepEqual(parsed.turns, [
    { speaker: "Transcript", statement: "First unstructured paragraph. Still here.", startTime: "" },
    { speaker: "Transcript", statement: "Second paragraph: keeps its prose colon.", startTime: "" },
  ]);
});

test("does not split URLs, times, incomplete labels, or prose colons", () => {
  const parsed = parsePlainText("Visit https://example.test:8443 today.\n\n12:34: meeting time.\n\nAlice:\n\nA note: this sentence is content");
  assert.deepEqual(parsed.turns, [
    { speaker: "Transcript", statement: "Visit https://example.test:8443 today.", startTime: "" },
    { speaker: "Transcript", statement: "12:34: meeting time.", startTime: "" },
    { speaker: "Transcript", statement: "Alice:", startTime: "" },
    { speaker: "Transcript", statement: "A note: this sentence is content", startTime: "" },
  ]);
});

test("honors a remaining-turn budget and stops with a stable limit warning", () => {
  const parsed = parsePlainText("Alice: First\n\nAlice: Second", { remainingTurns: 1 });
  assert.equal(parsed.turns.length, 1);
  assert.deepEqual(parsed.warnings, ["Transcript turn limit reached; remaining content was ignored."]);
});

test("never emits turn 100001", () => {
  const parsed = parsePlainText("Alice: Hello\n\n".repeat(100_001));
  assert.equal(parsed.turns.length, 100_000);
  assert.equal(parsed.warnings.at(-1), "Transcript turn limit reached; remaining content was ignored.");
});
