import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bibPath = path.join(root, "_bibliography", "papers.bib");
const coauthorsPath = path.join(root, "_data", "coauthors.yml");
const outputPath = path.join(root, "src", "data", "publications.json");
const filteredBibtexKeywords = new Set([
  "abbr",
  "abstract",
  "additional_info",
  "altmetric",
  "annotation",
  "arxiv",
  "award",
  "award_name",
  "bibtex_show",
  "blog",
  "code",
  "full_paper",
  "google_scholar_id",
  "html",
  "inspirehep_id",
  "pdf",
  "poster",
  "preview",
  "selected",
  "slides",
  "supp",
  "video",
  "website",
]);

const readBalanced = (source, startIndex, openChar, closeChar) => {
  let depth = 0;
  for (let index = startIndex; index < source.length; index += 1) {
    const char = source[index];
    if (char === openChar) depth += 1;
    if (char === closeChar) depth -= 1;
    if (depth === 0) {
      return {
        value: source.slice(startIndex + 1, index),
        end: index + 1,
      };
    }
  }

  throw new Error(`Unclosed ${openChar}${closeChar} block in BibTeX file`);
};

const readQuoted = (source, startIndex) => {
  for (let index = startIndex + 1; index < source.length; index += 1) {
    if (source[index] === '"' && source[index - 1] !== "\\") {
      return {
        value: source.slice(startIndex + 1, index),
        end: index + 1,
      };
    }
  }

  throw new Error("Unclosed quoted value in BibTeX file");
};

const readBare = (source, startIndex) => {
  let end = startIndex;
  while (end < source.length && source[end] !== ",") end += 1;
  return {
    value: source.slice(startIndex, end).trim(),
    end,
  };
};

const parseFields = (source) => {
  const fields = {};
  const fieldList = [];
  let index = 0;

  while (index < source.length) {
    while (index < source.length && /[\s,]/.test(source[index])) index += 1;
    if (index >= source.length) break;

    const nameStart = index;
    while (index < source.length && /[^\s=]/.test(source[index])) index += 1;
    const name = source.slice(nameStart, index).trim().toLowerCase();

    while (index < source.length && /\s/.test(source[index])) index += 1;
    if (source[index] !== "=") {
      throw new Error(`Expected "=" after BibTeX field "${name}"`);
    }
    index += 1;

    while (index < source.length && /\s/.test(source[index])) index += 1;
    const valueReader =
      source[index] === "{"
        ? readBalanced(source, index, "{", "}")
        : source[index] === '"'
          ? readQuoted(source, index)
          : readBare(source, index);

    fields[name] = valueReader.value;
    fieldList.push({
      name,
      value: valueReader.value,
    });
    index = valueReader.end;
  }

  return { fields, fieldList };
};

const parseBibtex = (source) => {
  const entries = [];
  let index = 0;

  while (index < source.length) {
    const atIndex = source.indexOf("@", index);
    if (atIndex === -1) break;

    let typeEnd = atIndex + 1;
    while (typeEnd < source.length && /[A-Za-z]/.test(source[typeEnd])) typeEnd += 1;

    const entryType = source.slice(atIndex + 1, typeEnd).toLowerCase();
    const openIndex = source.indexOf("{", typeEnd);
    if (openIndex === -1) break;

    const entry = readBalanced(source, openIndex, "{", "}");
    const firstComma = entry.value.indexOf(",");
    if (firstComma === -1) {
      index = entry.end;
      continue;
    }

    const { fields, fieldList } = parseFields(entry.value.slice(firstComma + 1));

    entries.push({
      entryType,
      citationKey: entry.value.slice(0, firstComma).trim(),
      entryTags: fields,
      fieldList,
    });

    index = entry.end;
  }

  return entries;
};

const stripOuter = (value = "") =>
  String(value)
    .replace(/[{}]/g, "")
    .replace(/``/g, '"')
    .replace(/''/g, '"')
    .replace(/\\&/g, "&")
    .replace(/\\%/g, "%")
    .replace(/--/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const cleanBibtexValue = (value = "") =>
  stripOuter(value)
    .replace(/[*†‡§¶‖&^]/g, "")
    .replace(/"/g, '\\"');

const monthNames = new Map([
  ["jan", "January"],
  ["january", "January"],
  ["feb", "February"],
  ["february", "February"],
  ["mar", "March"],
  ["march", "March"],
  ["apr", "April"],
  ["april", "April"],
  ["may", "May"],
  ["jun", "June"],
  ["june", "June"],
  ["jul", "July"],
  ["july", "July"],
  ["aug", "August"],
  ["august", "August"],
  ["sep", "September"],
  ["september", "September"],
  ["oct", "October"],
  ["october", "October"],
  ["nov", "November"],
  ["november", "November"],
  ["dec", "December"],
  ["december", "December"],
]);

const bibtexFieldForDisplay = (field) => {
  if (field.name === "month") {
    const normalizedMonth = stripOuter(field.value).toLowerCase();
    const monthName = monthNames.get(normalizedMonth);

    if (monthName) {
      return `  ${field.name} = {${monthName}}`;
    }
  }

  return `  ${field.name} = {${cleanBibtexValue(field.value)}}`;
};

const bibtexForDisplay = (entry) => {
  const visibleFields = entry.fieldList.filter(
    (field) => !filteredBibtexKeywords.has(field.name),
  );

  const lines = visibleFields.map(bibtexFieldForDisplay);

  return `@${entry.entryType}{${entry.citationKey},\n${lines.join(",\n")}\n}`;
};

const normalizeForMatch = (value = "") =>
  stripOuter(value)
    .replace(/[."']/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const formatAuthor = (rawAuthor) => {
  const clean = stripOuter(rawAuthor);
  if (clean.includes(",")) {
    const [last, ...rest] = clean.split(",").map((part) => part.trim());
    const first = rest.join(" ").trim();
    return {
      display: first ? `${first} ${last}` : last,
      first,
      last,
    };
  }

  const parts = clean.split(/\s+/);
  const last = parts.pop() || clean;
  const first = parts.join(" ");
  return {
    display: clean,
    first,
    last,
  };
};

const loadCoauthorLinks = () => {
  if (!fs.existsSync(coauthorsPath)) return {};
  const raw = YAML.parse(fs.readFileSync(coauthorsPath, "utf8")) || {};
  const byLastName = {};

  for (const [lastName, entries] of Object.entries(raw)) {
    byLastName[normalizeForMatch(lastName)] = (entries || []).map((entry) => ({
      firstNames: (entry.firstname || []).map(normalizeForMatch),
      url: entry.url,
    }));
  }

  return byLastName;
};

const coauthorLinks = loadCoauthorLinks();

const authorWithLink = (rawAuthor) => {
  const author = formatAuthor(rawAuthor);
  const normalizedDisplay = normalizeForMatch(author.display);
  const isMe =
    normalizedDisplay === "jaewon kim" ||
    normalizedDisplay === "kim jaewon" ||
    normalizedDisplay.includes("jaewon kim");

  if (isMe) {
    return {
      ...author,
      isMe: true,
      url: null,
    };
  }

  const candidates = coauthorLinks[normalizeForMatch(author.last)] || [];
  const match = candidates.find((candidate) =>
    candidate.firstNames.includes(normalizeForMatch(author.first)),
  );

  return {
    ...author,
    isMe: false,
    url: match?.url || null,
  };
};

const splitAuthors = (authorField = "") =>
  authorField
    .split(/\s+and\s+/i)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(authorWithLink);

const assetPath = (folder, value) => {
  const clean = stripOuter(value);
  if (!clean) return null;
  if (/^https?:\/\//i.test(clean) || clean.startsWith("/")) return clean;
  return `/assets/${folder}/${clean}`;
};

const entries = parseBibtex(fs.readFileSync(bibPath, "utf8"));

const publications = entries
  .map((entry, index) => {
    const tags = entry.entryTags || {};
    const year = Number.parseInt(stripOuter(tags.year), 10);

    return {
      id: entry.citationKey,
      type: entry.entryType,
      order: index,
      title: stripOuter(tags.title),
      authors: splitAuthors(tags.author),
      venue: stripOuter(tags.abbr || tags.booktitle || tags.journal || ""),
      venueLong: stripOuter(tags.booktitle || tags.journal || ""),
      year: Number.isFinite(year) ? year : null,
      abstract: stripOuter(tags.abstract || ""),
      bibtex: normalizeForMatch(tags.bibtex_show) === "true" ? bibtexForDisplay(entry) : "",
      selected: normalizeForMatch(tags.selected) === "true",
      fullPaper: normalizeForMatch(tags.full_paper) === "true",
      thumbnail: assetPath("img/publication_preview", tags.preview),
      pdf: assetPath("pdf", tags.pdf),
      slides: assetPath("pdf", tags.slides),
      html: assetPath("", tags.html),
      video: assetPath("", tags.video),
      doi: stripOuter(tags.doi || ""),
      keywords: stripOuter(tags.keywords || ""),
    };
  })
  .filter((publication) => publication.title && publication.year)
  .sort((a, b) => b.year - a.year || a.order - b.order);

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(publications, null, 2)}\n`);

console.log(`Wrote ${publications.length} publications to ${path.relative(root, outputPath)}`);
