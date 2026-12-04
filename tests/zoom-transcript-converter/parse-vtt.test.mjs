import assert from "node:assert/strict";
import test from "node:test";

import { looksLikeVtt, parseVtt } from "../../src/lib/zoom-transcript-converter/parse-vtt.mjs";
import { normalizeTurns } from "../../src/lib/zoom-transcript-converter/normalize.mjs";

test("detects a WEBVTT header or validated timing line", () => {
  assert.equal(looksLikeVtt("\uFEFFWEBVTT\r\nKind: captions"), true);
  assert.equal(looksLikeVtt("ordinary text\n01:02.300 --> 01:05.000\nHello"), true);
  assert.equal(looksLikeVtt("00:00:01 --> nonsense\nHello"), false);
});

test("parses optional numeric and nonnumeric cue identifiers with CRLF and BOM", () => {
  const parsed = parseVtt("\uFEFFWEBVTT\r\n\r\n1\r\n00:00:01.000 --> 00:00:02.000\r\nAlice: First\r\n\r\nintro-cue\r\n01:02.000 --> 01:03.000\r\nBob: Second");
  assert.deepEqual(parsed.turns, [
    { speaker: "Alice", statement: "First", startTime: "00:00:01" },
    { speaker: "Bob", statement: "Second", startTime: "00:01:02" },
  ]);
});

test("skips NOTE STYLE and REGION blocks", () => {
  const parsed = parseVtt(`WEBVTT

NOTE private note
not a cue

STYLE
::cue { color: lime; }

REGION
id:bottom

00:00:01.000 --> 00:00:02.000
Alice: Kept`);
  assert.deepEqual(parsed.turns, [
    { speaker: "Alice", statement: "Kept", startTime: "00:00:01" },
  ]);
});

test("multiline cues and URLs remain one speaker turn", () => {
  const parsed = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:03.000
Alice: Visit https://example.test:8443
then return.`);
  assert.deepEqual(parsed.turns, [
    { speaker: "Alice", statement: "Visit https://example.test:8443 then return.", startTime: "00:00:01" },
  ]);
});

test("recognizes international and punctuated cue speakers for filename anonymization", () => {
  const parsed = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:02.000
李明: First

00:00:03.000 --> 00:00:04.000
Alice Johnson (Host): Second

00:00:05.000 --> 00:00:06.000
Dr Jane van Doe: Third`);
  assert.deepEqual(parsed.turns.map((turn) => turn.speaker), ["李明", "Alice Johnson (Host)", "Dr Jane van Doe"]);
  const normalized = normalizeTurns(parsed.turns, {
    filename: "interview_P74.vtt",
    replaceParticipantNames: true,
    mergeConsecutive: false,
    preservedNames: [],
  });
  assert.deepEqual(normalized.turns.map((turn) => turn.speaker), ["P74", "P74", "P74"]);
});

test("restricts numbered cue labels to explicit speaker roles", () => {
  const parsed = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:02.000
Guest 1: Hello

00:00:03.000 --> 00:00:04.000
Participant 12: Hi

00:00:05.000 --> 00:00:06.000
Question 1: What changed?

00:00:07.000 --> 00:00:08.000
Chapter 2: Results

00:00:09.000 --> 00:00:10.000
Step 3: Continue`);
  assert.deepEqual(parsed.turns.map(({ speaker, statement }) => ({ speaker, statement })), [
    { speaker: "Guest 1", statement: "Hello" },
    { speaker: "Participant 12", statement: "Hi" },
    { speaker: "Transcript", statement: "Question 1: What changed?" },
    { speaker: "Transcript", statement: "Chapter 2: Results" },
    { speaker: "Transcript", statement: "Step 3: Continue" },
  ]);
});

test("extracts voice tags, strips tags, and decodes VTT entities", () => {
  const parsed = parseVtt(`WEBVTT

00:00:01,250 --> 00:00:02,500
<v Thea Klein-Balajee><i>Fish &amp; chips</i> &lt;3&rlm;</v>`);
  assert.deepEqual(parsed.turns, [
    { speaker: "Thea Klein-Balajee", statement: "Fish & chips <3‏", startTime: "00:00:01" },
  ]);
});

test("does not interpret prose colons as a speaker and warns for malformed timing", () => {
  const parsed = parseVtt(`WEBVTT

00:00:01 --> 00:00:02
This is prose: it remains whole.

bad --> 00:00:03
Ignored`);
  assert.deepEqual(parsed.turns, [
    { speaker: "Transcript", statement: "This is prose: it remains whole.", startTime: "00:00:01" },
  ]);
  assert.equal(parsed.warnings.length, 1);
});

test("keeps URL, time, incomplete-label, and prose colons as cue content", () => {
  const parsed = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:02.000
Visit https://example.test:8443 today.

00:00:03.000 --> 00:00:04.000
12:34: meeting time.

00:00:05.000 --> 00:00:06.000
Alice:

00:00:07.000 --> 00:00:08.000
A note: this sentence is content`);
  assert.deepEqual(parsed.turns.map(({ speaker, statement }) => ({ speaker, statement })), [
    { speaker: "Transcript", statement: "Visit https://example.test:8443 today." },
    { speaker: "Transcript", statement: "12:34: meeting time." },
    { speaker: "Transcript", statement: "Alice:" },
    { speaker: "Transcript", statement: "A note: this sentence is content" },
  ]);
});

test("accounts for orphan and malformed post-header blocks with bounded aggregate warnings", () => {
  const orphans = Array.from({ length: 200 }, (_, index) => `orphan-${index}\nimportant text`).join("\n\n");
  const malformed = Array.from({ length: 150 }, () => "bad --> 00:00:03\nignored text").join("\n\n");
  const parsed = parseVtt(`WEBVTT

orphan-cue
important text

${orphans}

${malformed}

00:00:04.000 --> 00:00:05.000

00:00:06.000 --> 00:00:07.000
Alice: Kept`);
  assert.deepEqual(parsed.turns, [
    { speaker: "Alice", statement: "Kept", startTime: "00:00:06" },
  ]);
  assert.deepEqual(parsed.warnings, [
    "Ignored 201 WebVTT blocks without valid cue timings.",
    "Ignored 150 malformed WebVTT timing blocks.",
    "Ignored 1 WebVTT cue with no usable text.",
  ]);
});

test("warns when no usable cues remain", () => {
  const parsed = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Alice></v>");
  assert.deepEqual(parsed.turns, []);
  assert.equal(parsed.warnings.length, 1);
});

test("honors a remaining-turn budget and stops with a stable limit warning", () => {
  const parsed = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:02.000
Alice: First

00:00:03.000 --> 00:00:04.000
Alice: Second`, { remainingTurns: 1 });
  assert.equal(parsed.turns.length, 1);
  assert.deepEqual(parsed.warnings, ["Transcript turn limit reached; remaining content was ignored."]);
});

test("never emits turn 100001", () => {
  const cue = "00:00:01.000 --> 00:00:02.000\nAlice: Hello\n\n";
  const parsed = parseVtt(`WEBVTT\n\n${cue.repeat(100_001)}`);
  assert.equal(parsed.turns.length, 100_000);
  assert.equal(parsed.warnings.at(-1), "Transcript turn limit reached; remaining content was ignored.");
});
