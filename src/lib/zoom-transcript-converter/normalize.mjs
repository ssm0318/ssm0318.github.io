export const DEFAULT_PRESERVED_NAMES = Object.freeze(["JaeWon Kim", "Thea Klein-Balajee"]);

function normalizeDisplay(value) {
  return String(value ?? "").trim().replace(/\s+/gu, " ");
}

function comparisonKey(value) {
  return normalizeDisplay(value).toLowerCase();
}

function preservedValues(value) {
  if (typeof value === "string") return parsePreservedNames(value);
  if (value && typeof value[Symbol.iterator] === "function") {
    return Object.freeze(Array.from(value, normalizeDisplay).filter(Boolean));
  }
  return DEFAULT_PRESERVED_NAMES;
}

export function extractParticipantId(filename) {
  const match = /(?:^|[^A-Za-z0-9])p(\d+)(?=$|[^A-Za-z0-9])/iu.exec(String(filename ?? ""));
  return match ? `P${match[1]}` : "";
}

export function parsePreservedNames(value) {
  const names = [];
  const seen = new Set();
  for (const rawName of String(value ?? "").split(/[,\n]/u)) {
    const name = normalizeDisplay(rawName);
    const key = comparisonKey(name);
    if (name && !seen.has(key)) {
      seen.add(key);
      names.push(name);
    }
  }
  return Object.freeze(names);
}

function timestampFields(value) {
  const match = /^(?:(\d+):)?(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/u.exec(String(value ?? ""));
  if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) return null;
  return [
    Number(match[1] ?? 0),
    Number(match[2]),
    Number(match[3]),
    Number((match[4] ?? "").padEnd(3, "0")),
  ];
}

function earlierTime(left, right) {
  if (!left) return right;
  if (!right) return left;
  const leftFields = timestampFields(left);
  const rightFields = timestampFields(right);
  if (!leftFields) return rightFields ? right : left;
  if (!rightFields) return left;
  for (let index = 0; index < leftFields.length; index += 1) {
    if (rightFields[index] < leftFields[index]) return right;
    if (rightFields[index] > leftFields[index]) return left;
  }
  return left;
}

export function normalizeTurns(turns, options = {}) {
  const sourceTurns = Array.isArray(turns) ? turns : [];
  const participantId = extractParticipantId(options.filename);
  const replaceParticipantNames = options.replaceParticipantNames ?? options.anonymize ?? true;
  const mergeConsecutive = options.mergeConsecutive ?? options.merge ?? true;
  const preserved = new Set(preservedValues(options.preservedNames).map(comparisonKey));
  const warnings = [];

  if (replaceParticipantNames && !participantId && sourceTurns.some((turn) => comparisonKey(turn?.speaker) !== "transcript")) {
    warnings.push("No participant ID was found in the filename; original speaker names were retained.");
  }

  const normalized = [];
  for (const turn of sourceTurns) {
    const originalSpeaker = normalizeDisplay(turn?.speaker) || "Transcript";
    const key = comparisonKey(originalSpeaker);
    let speaker = originalSpeaker;
    if (key === "transcript") {
      speaker = "Transcript";
    } else if (replaceParticipantNames && participantId && !preserved.has(key)) {
      speaker = participantId;
    }
    normalized.push({
      speaker,
      statement: String(turn?.statement ?? ""),
      startTime: String(turn?.startTime ?? ""),
    });
  }

  const output = [];
  for (const turn of normalized) {
    const previous = output.at(-1);
    if (mergeConsecutive && previous && comparisonKey(previous.speaker) === comparisonKey(turn.speaker)) {
      const before = previous.statement.trim();
      const after = turn.statement.trim();
      previous.statement = before && after ? `${before} ${after}` : before || after;
      previous.startTime = earlierTime(previous.startTime, turn.startTime);
    } else {
      output.push({ ...turn });
    }
  }

  return Object.freeze({
    turns: Object.freeze(output.map((turn) => Object.freeze(turn))),
    participantId,
    warnings: Object.freeze(warnings),
  });
}
