const MAX_LABEL_LENGTH = 80;
const MAX_LABEL_TOKENS = 8;
const LABEL_TOKEN = /^[\p{L}\p{M}\p{N},.'’_-]+$/u;
const PARENTHETICAL = /^(.*?)(?:\s+(\([\p{L}\p{M}\p{N}\s/.'’&+_-]{1,32}\)))?$/u;
const LOWERCASE_CONNECTORS = new Set([
  "al", "and", "bin", "da", "de", "del", "della", "der", "di", "dos", "du",
  "el", "la", "le", "of", "the", "van", "von", "y",
]);
const NUMBERED_SPEAKER_ROLES = new Set(["guest", "panelist", "participant", "speaker"]);

function isDisplayNameToken(token, index, total) {
  if (token === "&") return index > 0 && index < total - 1;
  if (!LABEL_TOKEN.test(token)) return false;
  if (/^\p{N}+$/u.test(token)) return index > 0;
  const letters = token.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const hasCasedLetter = letters.some((letter) => /[\p{Lu}\p{Ll}]/u.test(letter));
  if (!hasCasedLetter) return true;
  if (index > 0 && index < total - 1 && LOWERCASE_CONNECTORS.has(token.toLocaleLowerCase("en-US"))) {
    return token === token.toLocaleLowerCase("en-US");
  }
  const firstCased = letters.find((letter) => /[\p{Lu}\p{Ll}]/u.test(letter));
  return Boolean(firstCased && /\p{Lu}/u.test(firstCased));
}

export function isSpeakerLabel(value) {
  const label = String(value ?? "").trim();
  if (!label || label.length > MAX_LABEL_LENGTH || /[\r\n:<>]/u.test(label)) return false;
  const parenthetical = PARENTHETICAL.exec(label);
  if (!parenthetical) return false;
  const base = parenthetical[1].trim();
  const tokens = base.split(/\s+/u);
  if (tokens.length === 0 || tokens.length > MAX_LABEL_TOKENS) return false;
  const numericTokens = tokens.filter((token) => /^\p{N}+$/u.test(token));
  if (numericTokens.length > 0 && !(
    tokens.length === 2
    && numericTokens.length === 1
    && /^\p{N}+$/u.test(tokens[1])
    && NUMBERED_SPEAKER_ROLES.has(tokens[0].toLocaleLowerCase("en-US"))
  )) return false;
  return tokens.every((token, index) => isDisplayNameToken(token, index, tokens.length));
}

export function parseLeadingSpeaker(value) {
  const match = /^\s*(.{1,80}?):\s+(\S(?:.*\S)?)\s*$/u.exec(String(value ?? ""));
  if (!match || !isSpeakerLabel(match[1])) return null;
  return Object.freeze({ speaker: match[1].trim(), statement: match[2] });
}
