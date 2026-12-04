import { TRANSCRIPT_LIMITS } from "./constants.mjs";
import { parseLeadingSpeaker } from "./speaker-label.mjs";

const TIMESTAMP = "(?:(\\d{2,}):)?(\\d{2}):(\\d{2})(?:[.,]\\d{3})?";
const TIMING_LINE = new RegExp(`^\\s*(${TIMESTAMP})\\s+-->\\s+(${TIMESTAMP})(?:\\s+.*)?\\s*$`, "u");
const VOICE_TAG = /^\s*<v(?:\.[^\s>]+)?\s+([^>]+)>/iu;
const VTT_TAG = /<[^>]*>/gu;
const TURN_LIMIT_WARNING = "Transcript turn limit reached; remaining content was ignored.";

function maximumTurns(remainingTurns) {
  if (remainingTurns === undefined) return TRANSCRIPT_LIMITS.turns;
  if (!Number.isSafeInteger(remainingTurns) || remainingTurns < 0) return 0;
  return Math.min(remainingTurns, TRANSCRIPT_LIMITS.turns);
}

function normalizeLines(text) {
  return String(text ?? "")
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/gu, "\n")
    .split("\n");
}

function parseTimestamp(value) {
  const match = new RegExp(`^${TIMESTAMP}$`, "u").exec(value);
  if (!match) return null;
  const [, hours = "00", minutes, seconds] = match;
  if (Number(minutes) > 59 || Number(seconds) > 59) return null;
  return `${hours.padStart(2, "0")}:${minutes}:${seconds}`;
}

function timingMatch(line) {
  const match = TIMING_LINE.exec(line);
  if (!match) return null;
  const startTime = parseTimestamp(match[1]);
  const endTime = parseTimestamp(match[5]);
  return startTime && endTime ? { startTime } : null;
}

function decodeEntities(value) {
  return value
    .replace(/&lrm;/gu, "\u200e")
    .replace(/&rlm;/gu, "\u200f")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&amp;/gu, "&");
}

function textFromCue(lines) {
  return decodeEntities(lines.join(" ").replace(VTT_TAG, "")).replace(/\s+/gu, " ").trim();
}

function turnFromCue(lines, startTime) {
  const first = lines[0] ?? "";
  const voice = VOICE_TAG.exec(first);
  const statement = textFromCue(lines);
  if (!statement) return null;

  if (voice) {
    return { speaker: voice[1].trim(), statement, startTime };
  }
  const speaker = parseLeadingSpeaker(statement);
  if (speaker) {
    return { speaker: speaker.speaker, statement: speaker.statement, startTime };
  }
  return { speaker: "Transcript", statement, startTime };
}

export function looksLikeVtt(text) {
  const lines = normalizeLines(text);
  return /^WEBVTT(?:\s|$)/iu.test(lines[0] ?? "") || lines.some((line) => timingMatch(line) !== null);
}

export function parseVtt(text, options = {}) {
  const lines = normalizeLines(text);
  const turns = [];
  const warnings = [];
  const maximum = maximumTurns(options.remainingTurns);
  const ignored = { emptyCue: 0, malformedTiming: 0, untimedBlock: 0 };
  let limitReached = false;
  let index = 0;
  if (/^WEBVTT(?:\s|$)/iu.test(lines[0] ?? "")) {
    while (index < lines.length && lines[index].trim()) index += 1;
  }

  while (index < lines.length) {
    while (index < lines.length && !lines[index].trim()) index += 1;
    if (index >= lines.length) break;
    const block = [];
    while (index < lines.length && lines[index].trim()) {
      block.push(lines[index]);
      index += 1;
    }
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/iu.test(block[0] ?? "")) continue;

    let timingIndex = timingMatch(block[0] ?? "") ? 0 : -1;
    if (timingIndex < 0 && block.length > 1 && timingMatch(block[1])) timingIndex = 1;
    if (timingIndex < 0) {
      if (block.some((line) => line.includes("-->"))) ignored.malformedTiming += 1;
      else ignored.untimedBlock += 1;
      continue;
    }
    const timing = timingMatch(block[timingIndex]);
    const body = block.slice(timingIndex + 1);
    const turn = turnFromCue(body, timing.startTime);
    if (turn && turns.length >= maximum) {
      limitReached = true;
      break;
    }
    if (turn) turns.push(Object.freeze(turn));
    else ignored.emptyCue += 1;
  }

  if (ignored.untimedBlock) warnings.push(`Ignored ${ignored.untimedBlock} WebVTT ${ignored.untimedBlock === 1 ? "block" : "blocks"} without valid cue timings.`);
  if (ignored.malformedTiming) warnings.push(`Ignored ${ignored.malformedTiming} malformed WebVTT timing ${ignored.malformedTiming === 1 ? "block" : "blocks"}.`);
  if (ignored.emptyCue) warnings.push(`Ignored ${ignored.emptyCue} WebVTT ${ignored.emptyCue === 1 ? "cue" : "cues"} with no usable text.`);
  if (limitReached) warnings.push(TURN_LIMIT_WARNING);
  if (turns.length === 0 && warnings.length === 0) {
    warnings.push("No usable WebVTT cues were found.");
  }
  return Object.freeze({
    turns: Object.freeze(turns),
    warnings: Object.freeze(warnings),
  });
}
