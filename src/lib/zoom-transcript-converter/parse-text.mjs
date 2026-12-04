import { TRANSCRIPT_LIMITS } from "./constants.mjs";
import { isSpeakerLabel, parseLeadingSpeaker } from "./speaker-label.mjs";

const TIME = "\\d{2,}:\\d{2}:\\d{2}";
const BRACKETED_TURN = new RegExp(`^\\s*\\[(${TIME})\\]\\s+(.+)\\s*$`, "u");
const TIMED_TURN = new RegExp(`^\\s*(${TIME})\\s+(.+)\\s*$`, "u");
const SPEAKER_HEADER = new RegExp(`^\\s*(.+?)\\s+(${TIME})\\s*$`, "u");
const TURN_LIMIT_WARNING = "Transcript turn limit reached; remaining content was ignored.";

function maximumTurns(remainingTurns) {
  if (remainingTurns === undefined) return TRANSCRIPT_LIMITS.turns;
  if (!Number.isSafeInteger(remainingTurns) || remainingTurns < 0) return 0;
  return Math.min(remainingTurns, TRANSCRIPT_LIMITS.turns);
}

function validTime(value) {
  const match = /^(\d{2,}):(\d{2}):(\d{2})$/u.exec(value);
  return match && Number(match[2]) <= 59 && Number(match[3]) <= 59;
}

function cleanStatement(value) {
  return value.replace(/\s+/gu, " ").trim();
}

function parseStructuredLine(line) {
  let match = BRACKETED_TURN.exec(line);
  if (match && validTime(match[1])) {
    const turn = parseLeadingSpeaker(match[2]);
    if (turn) return { ...turn, startTime: match[1] };
  }
  match = TIMED_TURN.exec(line);
  if (match && validTime(match[1])) {
    const turn = parseLeadingSpeaker(match[2]);
    if (turn) return { ...turn, startTime: match[1] };
  }
  const turn = parseLeadingSpeaker(line);
  if (turn) return { ...turn, startTime: "" };
  match = SPEAKER_HEADER.exec(line);
  if (match && validTime(match[2]) && isSpeakerLabel(match[1])) {
    return { speaker: match[1], startTime: match[2], statement: "" };
  }
  return null;
}

export function parsePlainText(text, options = {}) {
  const lines = String(text ?? "")
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/gu, "\n")
    .split("\n");
  const turns = [];
  const maximum = maximumTurns(options.remainingTurns);
  const warnings = [];
  let active = null;
  let limitReached = false;

  function finishActive() {
    if (!active) return;
    const statement = cleanStatement(active.parts.join(" "));
    if (statement) {
      if (turns.length >= maximum) {
        limitReached = true;
        active = null;
        return;
      }
      turns.push(Object.freeze({
        speaker: active.speaker,
        statement,
        startTime: active.startTime,
      }));
    }
    active = null;
  }

  for (const line of lines) {
    if (limitReached) break;
    if (!line.trim()) {
      finishActive();
      continue;
    }
    const structured = parseStructuredLine(line);
    if (structured) {
      finishActive();
      active = {
        speaker: structured.speaker,
        startTime: structured.startTime,
        parts: structured.statement ? [structured.statement] : [],
      };
      continue;
    }
    if (!active) {
      active = { speaker: "Transcript", startTime: "", parts: [] };
    }
    active.parts.push(line);
  }
  finishActive();
  if (limitReached) warnings.push(TURN_LIMIT_WARNING);

  return Object.freeze({
    turns: Object.freeze(turns),
    warnings: Object.freeze(warnings),
  });
}
