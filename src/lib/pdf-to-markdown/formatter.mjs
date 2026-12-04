import { PDF_TO_MARKDOWN_LIMITS } from "./constants.mjs";
import { PdfToMarkdownError } from "./diagnostic.mjs";

const COORDINATE_SCALE = 100;
const MARGIN_RATIO = 0.09;
const REPEATED_POSITION_TOLERANCE = 0.015;
const FULL_WIDTH_RATIO = 0.7;
const MAX_HEADING_CHARACTERS = 140;
const MAX_LAYOUT_DEPTH = 32;

function quantize(value) {
  const rounded = Math.round((value + Number.EPSILON) * COORDINATE_SCALE)
    / COORDINATE_SCALE;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeWhitespace(value) {
  return typeof value === "string"
    ? value
      .normalize("NFC")
      .replace(/[\t\n\v\f\r]+/gu, " ")
      .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/gu, "�")
      .replace(/\p{Cf}/gu, (character) => character === "\u00ad" ? character : "�")
      .replace(/\s+/gu, " ")
      .trim()
    : "";
}

function withoutSoftHyphens(value) {
  return value.replaceAll("\u00ad", "");
}

function capCodePoints(value, limit) {
  let codePoints = 0;
  let end = 0;
  for (const character of value) {
    if (codePoints >= limit) {
      break;
    }
    codePoints += 1;
    end += character.length;
  }
  return value.slice(0, end);
}

function textWeight(value) {
  return Math.max(1, value.length);
}

function finalSourceOrder(first, second) {
  return first.pageIndex - second.pageIndex
    || first.sourceIndex - second.sourceIndex;
}

function byBaseline(first, second) {
  return first.y - second.y
    || first.x - second.x
    || finalSourceOrder(first, second);
}

function byTopThenSource(first, second) {
  return first.top - second.top
    || first.x - second.x
    || finalSourceOrder(first, second);
}

function directionWeights(records) {
  const weights = { ltr: 0, rtl: 0, ttb: 0 };
  for (const record of records) {
    const direction = Object.hasOwn(weights, record.dir) ? record.dir : "ltr";
    weights[direction] += textWeight(record.text ?? record.str ?? "");
  }
  return weights;
}

function baseDirection(records) {
  const weights = directionWeights(records);
  if (weights.rtl > weights.ltr + weights.ttb) {
    return "rtl";
  }
  if (weights.ttb > weights.ltr + weights.rtl) {
    return "ttb";
  }
  return "ltr";
}

function weightedMode(records, valueFor, weightFor = (record) => textWeight(record.text ?? record.str ?? "")) {
  const weights = new Map();
  for (const record of records) {
    const value = valueFor(record);
    weights.set(value, (weights.get(value) ?? 0) + weightFor(record));
  }

  let selected;
  let selectedWeight = -1;
  for (const [value, weight] of weights) {
    if (weight > selectedWeight
      || (weight === selectedWeight && String(value) < String(selected))) {
      selected = value;
      selectedWeight = weight;
    }
  }
  return selected;
}

function inlineEscapedLength(value) {
  let length = value.length;
  for (const character of value) {
    if (character === "<" || character === ">") {
      length += 3;
    } else if (character === "&" || character === "$") {
      length += 4;
    } else if ("\\`*_[]()|#~".includes(character)) {
      length += 1;
    }
  }
  return length;
}

function provablyOversizedNonMarginRun(value, y, pageHeight) {
  const relativeY = y / pageHeight;
  return relativeY > MARGIN_RATIO
    && relativeY < 1 - MARGIN_RATIO
    && /^[\p{L}&$]/u.test(value)
    && !/-$/u.test(value)
    && value.length * 5 + 1 > PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits
    && inlineEscapedLength(value) + 1 > PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits;
}

function addToLexicon(lexicon, value) {
  const matcher = /\p{L}+(?:-\p{L}+)*|\p{N}+/gu;
  let match;
  while ((match = matcher.exec(value))) {
    if (match[0].length > 256) {
      continue;
    }
    const word = match[0].toLocaleLowerCase("und");
    (word.includes("-") ? lexicon.hyphenated : lexicon.joined).add(word);
  }
}

function isEligiblePositionedText(source, value) {
  if (!/[^\s\u00ad]/u.test(value)) {
    return false;
  }
  const x = quantize(source?.x);
  const y = quantize(source?.y);
  const width = quantize(source?.width);
  const height = quantize(source?.height);
  const fontSize = quantize(source?.fontSize);
  return Number.isFinite(x)
    && Number.isFinite(y)
    && Number.isFinite(width)
    && width > 0
    && Number.isFinite(height)
    && height > 0
    && Number.isFinite(fontSize)
    && fontSize > 0;
}

function preflightSourceText(model) {
  if (model.pages.length > PDF_TO_MARKDOWN_LIMITS.pages
    || (Number.isInteger(model.pageCount)
      && model.pageCount > PDF_TO_MARKDOWN_LIMITS.pages)) {
    throw new PdfToMarkdownError("pdf_page_limit");
  }
  let acceptedItems = 0;
  let sourceTextCodeUnits = 0;
  for (const sourcePage of model.pages) {
    const pageHeight = quantize(sourcePage?.height);
    const sourceItems = Array.isArray(sourcePage?.items) ? sourcePage.items : [];
    for (const source of sourceItems) {
      const sourceText = source?.str;
      if (typeof sourceText !== "string") {
        continue;
      }
      const normalizedSourceText = sourceText.normalize("NFC");
      if (isEligiblePositionedText(source, sourceText)) {
        acceptedItems += 1;
        if (acceptedItems > PDF_TO_MARKDOWN_LIMITS.textItems) {
          throw new PdfToMarkdownError("pdf_item_limit");
        }
      }
      sourceTextCodeUnits += normalizedSourceText.length;
      if (sourceTextCodeUnits > PDF_TO_MARKDOWN_LIMITS.sourceTextCodeUnits) {
        throw new PdfToMarkdownError("pdf_text_limit");
      }
      if (Number.isFinite(pageHeight) && pageHeight > 0
        && normalizedSourceText.length * 5 + 1 > PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits) {
        const value = withoutSoftHyphens(normalizeWhitespace(normalizedSourceText));
        const y = quantize(source?.y);
        if (Number.isFinite(y) && provablyOversizedNonMarginRun(value, y, pageHeight)) {
          throw new PdfToMarkdownError("markdown_limit");
        }
      }
    }
  }
}

function cloneDocumentModel(model) {
  if (!model || typeof model !== "object" || !Array.isArray(model.pages)) {
    throw new TypeError("A normalized PDF document model is required");
  }
  preflightSourceText(model);

  const pages = [];
  const lexicon = { joined: new Set(), hyphenated: new Set() };
  let acceptedItems = 0;
  let pagesWithoutText = 0;
  let hasNonLtr = false;
  for (let pageIndex = 0; pageIndex < model.pages.length; pageIndex += 1) {
    const sourcePage = model.pages[pageIndex];
    const width = quantize(sourcePage?.width);
    const height = quantize(sourcePage?.height);
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      throw new TypeError("PDF page geometry must be finite and positive");
    }

    const sourceItems = Array.isArray(sourcePage?.items) ? sourcePage.items : [];
    const items = [];
    for (let sourceIndex = 0; sourceIndex < sourceItems.length; sourceIndex += 1) {
      const source = sourceItems[sourceIndex];
      const originalText = typeof source?.str === "string"
        ? source.str.normalize("NFC")
        : "";
      const str = withoutSoftHyphens(normalizeWhitespace(originalText));
      const x = quantize(source?.x);
      const y = quantize(source?.y);
      const itemWidth = quantize(source?.width);
      const itemHeight = quantize(source?.height);
      const fontSize = quantize(source?.fontSize);
      if (!str
        || !Number.isFinite(x)
        || !Number.isFinite(y)
        || !Number.isFinite(itemWidth)
        || itemWidth <= 0
        || !Number.isFinite(itemHeight)
        || itemHeight <= 0
        || !Number.isFinite(fontSize)
        || fontSize <= 0) {
        continue;
      }

      if (provablyOversizedNonMarginRun(str, y, height)) {
        throw new PdfToMarkdownError("markdown_limit");
      }

      const direction = source?.dir === "rtl" || source?.dir === "ttb" ? source.dir : "ltr";
      acceptedItems += 1;
      if (acceptedItems > PDF_TO_MARKDOWN_LIMITS.textItems) {
        throw new PdfToMarkdownError("pdf_item_limit");
      }
      hasNonLtr ||= direction !== "ltr";
      addToLexicon(lexicon, str);

      items.push({
        runId: `${pageIndex}:${sourceIndex}`,
        pageIndex,
        sourceIndex,
        str,
        leadingSpace: /^\s/u.test(originalText),
        trailingSpace: /\s$/u.test(originalText),
        x,
        y,
        width: itemWidth,
        height: itemHeight,
        right: quantize(x + itemWidth),
        top: quantize(y - itemHeight),
        bottom: y,
        fontSize,
        fontName: typeof source?.fontName === "string" ? source.fontName : "",
        dir: direction,
        hasEOL: source?.hasEOL === true,
      });
    }

    if (items.length === 0) {
      pagesWithoutText += 1;
    }
    const page = {
      pageIndex,
      number: Number.isInteger(sourcePage?.number) ? sourcePage.number : pageIndex + 1,
      width,
      height,
      items,
    };
    const rows = buildRows(page);
    pages.push({
      pageIndex: page.pageIndex,
      number: page.number,
      width: page.width,
      height: page.height,
      rows,
    });
  }

  const declaredPageCount = Number.isInteger(model.pageCount) && model.pageCount >= 0
    ? model.pageCount
    : pages.length;
  const sourceTitle = typeof model.metadata?.title === "string"
    ? capCodePoints(model.metadata.title, 1_000)
    : "";
  const title = withoutSoftHyphens(normalizeWhitespace(sourceTitle));
  return {
    metadata: { title },
    pageCount: declaredPageCount,
    pages,
    acceptedItems,
    pagesWithoutText,
    hasNonLtr,
    lexicon,
  };
}

function boxesOverlap(first, second) {
  return Math.min(first.bottom, second.bottom) + 0.01
    >= Math.max(first.top, second.top);
}

function canShareBaseline(anchor, item) {
  const tolerance = Math.max(1.5, 0.25 * Math.min(anchor.fontSize, item.fontSize));
  return Math.abs(anchor.y - item.y) <= tolerance && boxesOverlap(anchor, item);
}

function estimatedSpaceWidth(item) {
  const nonWhitespace = item.str.replace(/\s/gu, "").length;
  const measured = nonWhitespace > 0 ? item.width / nonWhitespace : item.fontSize * 0.5;
  return Math.min(item.fontSize * 0.8, Math.max(item.fontSize * 0.2, measured));
}

function geometricGap(first, second, direction) {
  return direction === "rtl"
    ? first.x - second.right
    : second.x - first.right;
}

function itemOrder(direction) {
  return (first, second) => {
    if (direction === "rtl") {
      return second.right - first.right
        || second.x - first.x
        || finalSourceOrder(first, second);
    }
    return first.x - second.x
      || first.right - second.right
      || finalSourceOrder(first, second);
  };
}

function joinItems(items, direction) {
  const pieces = [];
  for (let index = 0; index < items.length; index += 1) {
    const current = items[index];
    if (index > 0) {
      const previous = items[index - 1];
      const gap = geometricGap(previous, current, direction);
      const spaceWidth = (estimatedSpaceWidth(previous) + estimatedSpaceWidth(current)) / 2;
      const wordBoundary = gap > Math.max(0.2 * Math.min(previous.fontSize, current.fontSize), 0.35 * spaceWidth);
      if ((previous.trailingSpace || current.leadingSpace || wordBoundary)
        && !/\s$/u.test(previous.str)
        && !/^\s/u.test(current.str)) {
        pieces.push(" ");
      }
    }
    pieces.push(current.str);
  }
  return normalizeWhitespace(pieces.join(""));
}

function makeFragment(items, row, fragmentIndex, page) {
  const direction = row.direction;
  let x = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  let sourceIndex = Number.POSITIVE_INFINITY;
  let totalWeight = 0;
  let weightedSizeTotal = 0;
  for (const item of items) {
    const weight = textWeight(item.str);
    x = Math.min(x, item.x);
    right = Math.max(right, item.right);
    top = Math.min(top, item.top);
    bottom = Math.max(bottom, item.bottom);
    sourceIndex = Math.min(sourceIndex, item.sourceIndex);
    totalWeight += weight;
    weightedSizeTotal += item.fontSize * weight;
  }
  const weightedSize = weightedSizeTotal / totalWeight;
  const fontName = weightedMode(items, (item) => item.fontName) ?? "";
  return {
    id: `${page.pageIndex}:f:${row.rowIndex}:${fragmentIndex}`,
    pageIndex: page.pageIndex,
    pageNumber: page.number,
    pageWidth: page.width,
    pageHeight: page.height,
    rowIndex: row.rowIndex,
    sourceIndex,
    text: joinItems(items, direction),
    x: quantize(x),
    y: quantize(row.anchor.y),
    width: quantize(right - x),
    height: quantize(bottom - top),
    right: quantize(right),
    top: quantize(top),
    bottom: quantize(bottom),
    fontSize: quantize(weightedSize),
    fontName,
    dir: direction,
    hasEOL: items.some((item) => item.hasEOL),
    itemCount: items.length,
    firstRunId: items[0].runId,
    lastRunId: items[items.length - 1].runId,
  };
}

function splitRowIntoFragments(row, page) {
  const ordered = row.items.slice().sort(itemOrder(row.direction));
  const groups = [];
  let current = [];
  for (const item of ordered) {
    if (current.length > 0) {
      const previous = current[current.length - 1];
      const em = Math.min(previous.fontSize, item.fontSize);
      const spaceWidth = (estimatedSpaceWidth(previous) + estimatedSpaceWidth(item)) / 2;
      const splitThreshold = Math.max(
        2.5 * spaceWidth,
        1.5 * em,
        0.02 * page.width,
      );
      if (geometricGap(previous, item, row.direction) > splitThreshold) {
        groups.push(current);
        current = [];
      }
    }
    current.push(item);
  }
  if (current.length > 0) {
    groups.push(current);
  }

  const fragments = groups.map((items, fragmentIndex) => makeFragment(
    items,
    row,
    fragmentIndex,
    page,
  ));
  for (const fragment of fragments) {
    fragment.rowFragmentCount = fragments.length;
  }
  return fragments;
}

function buildRows(page) {
  const items = page.items.slice().sort(byBaseline);
  const rows = [];
  let current;
  for (const item of items) {
    if (!current || !canShareBaseline(current.anchor, item)) {
      current = {
        rowIndex: rows.length,
        anchor: item,
        items: [],
      };
      rows.push(current);
    }
    current.items.push(item);
  }

  for (const row of rows) {
    row.direction = baseDirection(row.items);
    row.fragments = splitRowIntoFragments(row, page);
    row.y = row.anchor.y;
    row.sourceIndex = row.items.reduce(
      (minimum, item) => Math.min(minimum, item.sourceIndex),
      Number.POSITIVE_INFINITY,
    );
    delete row.anchor;
    delete row.items;
  }
  return rows;
}

function marginZone(fragment) {
  const relative = fragment.y / fragment.pageHeight;
  if (relative <= MARGIN_RATIO) {
    return "top";
  }
  if (relative >= 1 - MARGIN_RATIO) {
    return "bottom";
  }
  return "";
}

function normalizedMarginText(value) {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/\p{N}+/gu, "#");
}

function numericOnlyMargin(value) {
  const compact = normalizeWhitespace(value).replace(/[\s()[\]{}./,:;–—-]/gu, "");
  return compact.length > 0 && /^\p{N}+$/u.test(compact);
}

function collectMarginCandidates(pages) {
  const candidates = [];
  for (const page of pages) {
    for (const row of page.rows) {
      for (const fragment of row.fragments) {
        const zone = marginZone(fragment);
        if (!zone) {
          continue;
        }
        candidates.push({
          fragment,
          zone,
          normalizedText: normalizedMarginText(fragment.text),
          relativePosition: fragment.y / fragment.pageHeight,
        });
      }
    }
  }
  return candidates;
}

function repeatedMarginIds(pages, pageCount) {
  const candidates = collectMarginCandidates(pages);
  const suppressed = new Set();
  if (pageCount > 1) {
    for (const candidate of candidates) {
      if (numericOnlyMargin(candidate.fragment.text)) {
        suppressed.add(candidate.fragment.id);
      }
    }
  }

  const bySignature = new Map();
  for (const candidate of candidates) {
    if (!candidate.normalizedText) {
      continue;
    }
    const signature = `${candidate.zone}\u0000${candidate.normalizedText}`;
    const matches = bySignature.get(signature) ?? [];
    matches.push(candidate);
    bySignature.set(signature, matches);
  }

  const requiredPages = Math.max(3, Math.ceil(pageCount * 0.6));
  for (const matches of bySignature.values()) {
    matches.sort((first, second) => first.relativePosition - second.relativePosition
      || finalSourceOrder(first.fragment, second.fragment));
    let cluster = [];
    let clusterAnchor = 0;
    const finishCluster = () => {
      const distinctPages = new Set();
      for (const candidate of cluster) {
        distinctPages.add(candidate.fragment.pageIndex);
      }
      if (distinctPages.size >= requiredPages) {
        for (const candidate of cluster) {
          suppressed.add(candidate.fragment.id);
        }
      }
    };

    for (const candidate of matches) {
      if (cluster.length === 0
        || Math.abs(candidate.relativePosition - clusterAnchor) <= REPEATED_POSITION_TOLERANCE) {
        if (cluster.length === 0) {
          clusterAnchor = candidate.relativePosition;
        }
        cluster.push(candidate);
      } else {
        finishCluster();
        cluster = [candidate];
        clusterAnchor = candidate.relativePosition;
      }
    }
    finishCluster();
  }
  return suppressed;
}

function calculateBodySize(pages, suppressed) {
  const nonMargin = [];
  const fallback = [];
  for (const page of pages) {
    for (const row of page.rows) {
      for (const fragment of row.fragments) {
        if (suppressed.has(fragment.id)) {
          continue;
        }
        fallback.push(fragment);
        if (!marginZone(fragment)) {
          nonMargin.push(fragment);
        }
      }
    }
  }
  const source = nonMargin.length > 0 ? nonMargin : fallback;
  if (source.length === 0) {
    return 11;
  }
  return Number(weightedMode(
    source,
    (fragment) => Math.round(fragment.fontSize * 4) / 4,
  ));
}

function alignedRow(reference, candidate, tolerance) {
  if (reference.length !== candidate.length) {
    return false;
  }
  for (let index = 0; index < reference.length; index += 1) {
    if (Math.abs(reference[index].x - candidate[index].x) > tolerance) {
      return false;
    }
  }
  return true;
}

function wordCount(value) {
  let count = 0;
  const matcher = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
  while (matcher.exec(value)) {
    count += 1;
  }
  return count;
}

function resemblesParallelProse(rows, pageWidth) {
  const columnCount = rows[0]?.length ?? 0;
  let narrativeCells = 0;
  let totalCells = 0;
  for (const row of rows) {
    for (const cell of row) {
      narrativeCells += wordCount(cell.text) >= 2 ? 1 : 0;
      totalCells += 1;
    }
  }
  if (columnCount < 2 || narrativeCells < 0.75 * totalCells) {
    return false;
  }

  let narrowestMean = Number.POSITIVE_INFINITY;
  let widestMean = Number.NEGATIVE_INFINITY;
  for (let column = 0; column < columnCount; column += 1) {
    let totalWidth = 0;
    let minimum = Number.POSITIVE_INFINITY;
    let maximum = Number.NEGATIVE_INFINITY;
    for (const row of rows) {
      const width = row[column].width;
      totalWidth += width;
      minimum = Math.min(minimum, width);
      maximum = Math.max(maximum, width);
    }
    const mean = totalWidth / rows.length;
    if (maximum - minimum > Math.max(8, 0.35 * mean)) {
      return false;
    }
    narrowestMean = Math.min(narrowestMean, mean);
    widestMean = Math.max(widestMean, mean);
  }
  return narrowestMean > 0
    && widestMean / narrowestMean <= 1.5
    && widestMean <= 0.6 * pageWidth;
}

function firstTableRowIsDistinct(rows) {
  if (rows.length < 2) {
    return false;
  }
  const first = rows[0];
  const rest = rows.slice(1);
  for (let column = 0; column < first.length; column += 1) {
    const later = rest.map((row) => row[column]);
    const laterFont = weightedMode(later, (cell) => cell.fontName) ?? "";
    const laterSize = later.reduce((total, cell) => total + cell.fontSize, 0) / later.length;
    if (first[column].fontName !== laterFont
      || Math.abs(first[column].fontSize - laterSize) >= 0.5) {
      return true;
    }
  }

  if (rows.length >= 3) {
    const firstGap = rows[1][0].y - rows[0][0].y;
    const laterGaps = [];
    for (let index = 2; index < rows.length; index += 1) {
      laterGaps.push(rows[index][0].y - rows[index - 1][0].y);
    }
    const laterAverage = laterGaps.reduce((total, gap) => total + gap, 0) / laterGaps.length;
    if (firstGap > laterAverage * 1.4) {
      return true;
    }
  }
  return false;
}

function tableNode(rows, page, tableIndex) {
  let x = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  let sourceIndex = Number.POSITIVE_INFINITY;
  const directionTotals = { ltr: 0, rtl: 0, ttb: 0 };
  let characterWeight = 0;
  for (const row of rows) {
    for (const fragment of row) {
      x = Math.min(x, fragment.x);
      right = Math.max(right, fragment.right);
      top = Math.min(top, fragment.top);
      bottom = Math.max(bottom, fragment.bottom);
      sourceIndex = Math.min(sourceIndex, fragment.sourceIndex);
      const weight = textWeight(fragment.text);
      characterWeight += weight;
      directionTotals[fragment.dir] += weight;
    }
  }
  const direction = directionTotals.rtl > directionTotals.ltr + directionTotals.ttb
    ? "rtl"
    : directionTotals.ttb > directionTotals.ltr + directionTotals.rtl ? "ttb" : "ltr";
  return {
    id: `${page.pageIndex}:table:${tableIndex}`,
    kind: "table",
    pageIndex: page.pageIndex,
    pageNumber: page.number,
    pageWidth: page.width,
    pageHeight: page.height,
    sourceIndex,
    rows,
    headerDistinct: firstTableRowIsDistinct(rows),
    anchors: rows[0].map((fragment) => fragment.x / page.width),
    x: quantize(x),
    y: quantize(rows[0][0].y),
    width: quantize(right - x),
    height: quantize(bottom - top),
    right: quantize(right),
    top: quantize(top),
    bottom: quantize(bottom),
    dir: direction,
    text: "",
    characterWeight,
  };
}

function detectTables(page, suppressed, bodySize) {
  const visibleRows = [];
  for (const row of page.rows) {
    const hasSuppressedFragment = row.fragments.some((fragment) => suppressed.has(fragment.id));
    row.visibleFragments = hasSuppressedFragment
      ? row.fragments.filter((fragment) => !suppressed.has(fragment.id))
      : row.fragments;
    row.visibleFragments.sort(
      (first, second) => first.x - second.x || finalSourceOrder(first, second),
    );
    if (row.visibleFragments.length > 0) {
      visibleRows.push(row);
    }
  }
  visibleRows.sort((first, second) => first.y - second.y || first.sourceIndex - second.sourceIndex);

  const tables = [];
  const consumed = new Set();
  const tolerance = Math.max(2, 0.25 * bodySize);
  const maximumRowGap = Math.max(3 * bodySize, 0.05 * page.height);
  for (let start = 0; start < visibleRows.length; start += 1) {
    const first = visibleRows[start];
    if (first.visibleFragments.length < 2) {
      continue;
    }
    const candidateRows = [first.visibleFragments];
    let end = start + 1;
    while (end < visibleRows.length) {
      const previous = visibleRows[end - 1];
      const candidate = visibleRows[end];
      if (candidate.y - previous.y > maximumRowGap
        || !alignedRow(first.visibleFragments, candidate.visibleFragments, tolerance)) {
        break;
      }
      candidateRows.push(candidate.visibleFragments);
      end += 1;
    }

    if (candidateRows.length >= 3) {
      if (!resemblesParallelProse(candidateRows, page.width)) {
        const table = tableNode(candidateRows, page, tables.length);
        tables.push(table);
        for (const row of candidateRows) {
          for (const fragment of row) {
            consumed.add(fragment.id);
          }
        }
      }
      start = end - 1;
    }
  }
  for (const row of page.rows) {
    delete row.visibleFragments;
  }
  return { tables, consumed };
}

function lineNode(fragment) {
  fragment.kind = "line";
  return fragment;
}

function regionDirection(nodes) {
  const weights = { ltr: 0, rtl: 0, ttb: 0 };
  for (const node of nodes) {
    if (node.kind === "table") {
      for (const row of node.rows) {
        for (const cell of row) {
          weights[cell.dir] += textWeight(cell.text);
        }
      }
    } else {
      weights[node.dir] += textWeight(node.text);
    }
  }
  if (weights.rtl > weights.ltr + weights.ttb) {
    return "rtl";
  }
  if (weights.ttb > weights.ltr + weights.rtl) {
    return "ttb";
  }
  return "ltr";
}

function simpleNodeOrder(nodes, direction = regionDirection(nodes)) {
  return nodes.slice().sort((first, second) => first.top - second.top
    || (direction === "rtl" ? second.right - first.right : first.x - second.x)
    || finalSourceOrder(first, second));
}

function horizontalCut(nodes, bodySize, pageHeight) {
  const ordered = nodes.slice().sort(byTopThenSource);
  let prefixBottom = Number.NEGATIVE_INFINITY;
  let selected;
  const minimumGap = Math.max(1.75 * bodySize, 0.025 * pageHeight);
  for (let index = 0; index < ordered.length - 1; index += 1) {
    prefixBottom = Math.max(prefixBottom, ordered[index].bottom);
    const gap = ordered[index + 1].top - prefixBottom;
    const balance = Math.min(index + 1, ordered.length - index - 1);
    const score = gap * balance;
    if (gap >= minimumGap
      && (!selected || score > selected.score || (score === selected.score && gap > selected.gap))) {
      selected = { index: index + 1, gap, score, ordered };
    }
  }
  if (!selected) {
    return null;
  }
  return [
    selected.ordered.slice(0, selected.index),
    selected.ordered.slice(selected.index),
  ];
}

function verticalCut(nodes, bodySize) {
  const ordered = nodes.slice().sort((first, second) => first.x - second.x
    || first.right - second.right
    || finalSourceOrder(first, second));
  let regionLeft = Number.POSITIVE_INFINITY;
  let regionRight = Number.NEGATIVE_INFINITY;
  for (const node of ordered) {
    regionLeft = Math.min(regionLeft, node.x);
    regionRight = Math.max(regionRight, node.right);
  }
  const regionWidth = regionRight - regionLeft;
  const minimumGutter = Math.max(1.5 * bodySize, 0.02 * regionWidth);
  let prefixRight = Number.NEGATIVE_INFINITY;
  let prefixWeight = 0;
  const totalWeight = ordered.reduce(
    (total, node) => total + (node.characterWeight ?? textWeight(node.text)),
    0,
  );
  let selected;
  for (let index = 0; index < ordered.length - 1; index += 1) {
    prefixRight = Math.max(prefixRight, ordered[index].right);
    prefixWeight += ordered[index].characterWeight ?? textWeight(ordered[index].text);
    const gap = ordered[index + 1].x - prefixRight;
    if (gap < minimumGutter) {
      continue;
    }
    const rightWeight = totalWeight - prefixWeight;
    if (prefixWeight < 2 || rightWeight < 2) {
      continue;
    }
    const balance = Math.min(index + 1, ordered.length - index - 1);
    const score = gap * balance;
    if (!selected || score > selected.score || (score === selected.score && gap > selected.gap)) {
      selected = { index: index + 1, gap, score };
    }
  }
  return selected
    ? [ordered.slice(0, selected.index), ordered.slice(selected.index)]
    : null;
}

function recordLayoutBounds(nodes) {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    left = Math.min(left, node.x);
    right = Math.max(right, node.right);
  }
  for (const node of nodes) {
    node.layoutLeft ??= left;
    node.layoutRight ??= right;
    node.layoutRegionSize ??= nodes.length;
  }
}

function appendAll(target, values) {
  for (const value of values) {
    target.push(value);
  }
}

function orderRegion(nodes, bodySize, pageHeight, depth = 0) {
  if (nodes.length <= 1 || depth >= MAX_LAYOUT_DEPTH) {
    recordLayoutBounds(nodes);
    return simpleNodeOrder(nodes);
  }

  const horizontal = horizontalCut(nodes, bodySize, pageHeight);
  if (horizontal) {
    return [
      ...orderRegion(horizontal[0], bodySize, pageHeight, depth + 1),
      ...orderRegion(horizontal[1], bodySize, pageHeight, depth + 1),
    ];
  }

  const vertical = verticalCut(nodes, bodySize);
  if (vertical) {
    for (const region of vertical) {
      for (const node of region) {
        node.layoutHasVerticalSplit = true;
      }
    }
    const direction = regionDirection(nodes);
    const regions = direction === "rtl" ? vertical.reverse() : vertical;
    return [
      ...orderRegion(regions[0], bodySize, pageHeight, depth + 1),
      ...orderRegion(regions[1], bodySize, pageHeight, depth + 1),
    ];
  }

  recordLayoutBounds(nodes);
  return simpleNodeOrder(nodes);
}

function orderPageNodes(nodes, page, bodySize) {
  if (nodes.length <= 1) {
    recordLayoutBounds(nodes);
    return nodes.slice();
  }
  const separators = nodes
    .filter((node) => node.kind === "line" && node.width >= FULL_WIDTH_RATIO * page.width)
    .sort((first, second) => first.top - second.top || finalSourceOrder(first, second));
  if (separators.length === 0) {
    return orderRegion(nodes, bodySize, page.height);
  }

  const separatorIds = new Set(separators.map((separator) => separator.id));
  const remaining = nodes
    .filter((node) => !separatorIds.has(node.id))
    .sort(byTopThenSource);
  const ordered = [];
  let cursor = 0;
  for (const separator of separators) {
    const before = [];
    while (cursor < remaining.length && remaining[cursor].top < separator.top) {
      before.push(remaining[cursor]);
      cursor += 1;
    }
    appendAll(ordered, orderRegion(before, bodySize, page.height));
    separator.layoutLeft ??= separator.x;
    separator.layoutRight ??= separator.right;
    separator.layoutRegionSize ??= 1;
    ordered.push(separator);
  }
  appendAll(ordered, orderRegion(remaining.slice(cursor), bodySize, page.height));
  return ordered;
}

function buildPageLayout(page, suppressed, bodySize) {
  const { tables, consumed } = detectTables(page, suppressed, bodySize);
  const nodes = tables.slice();
  for (const row of page.rows) {
    for (const fragment of row.fragments) {
      if (!suppressed.has(fragment.id) && !consumed.has(fragment.id)) {
        nodes.push(lineNode(fragment));
      }
    }
  }
  return orderPageNodes(nodes, page, bodySize);
}

function sentenceLike(value) {
  return /[.!?,;:]\s*["'’”\])}]*$/u.test(value);
}

function numberedSection(value) {
  return /^\p{N}+(?:\.\p{N}+)+\s+\S/u.test(value);
}

function annotateLineSeparation(nodes) {
  const lines = nodes
    .filter((node) => node.kind === "line")
    .sort((first, second) => first.y - second.y || finalSourceOrder(first, second));
  for (let index = 0; index < lines.length; index += 1) {
    lines[index].previousLineDistance = index > 0
      ? lines[index].y - lines[index - 1].y
      : Number.POSITIVE_INFINITY;
    lines[index].nextLineDistance = index + 1 < lines.length
      ? lines[index + 1].y - lines[index].y
      : Number.POSITIVE_INFINITY;
  }
  return lines;
}

function numberedSectionIsSeparated(node, bodySize) {
  return node.previousLineDistance >= 1.75 * bodySize
    && node.nextLineDistance >= 1.75 * bodySize;
}

function headingCandidates(layouts, bodySize) {
  const candidates = [];
  for (const layout of layouts) {
    const needsNumberedSeparation = layout.nodes.some((node) => node.kind === "line"
      && node.fontSize >= 0.9 * bodySize
      && numberedSection(node.text));
    const separatedLines = needsNumberedSeparation
      ? annotateLineSeparation(layout.nodes)
      : [];
    for (const node of layout.nodes) {
      if (node.kind !== "line"
        || node.rowFragmentCount !== 1
        || node.text.length === 0
        || node.text.length > MAX_HEADING_CHARACTERS
        || sentenceLike(node.text)) {
        continue;
      }
      const enlarged = node.fontSize >= 1.25 * bodySize;
      const separatedNumber = numberedSection(node.text)
        && node.fontSize >= 0.9 * bodySize
        && numberedSectionIsSeparated(node, bodySize);
      if (enlarged || separatedNumber) {
        candidates.push(node);
      }
    }
    for (const line of separatedLines) {
      delete line.previousLineDistance;
      delete line.nextLineDistance;
    }
  }
  return candidates;
}

function assignHeadingLevels(layouts, bodySize) {
  const candidates = headingCandidates(layouts, bodySize);
  const sizes = [...new Set(candidates.map((node) => Math.round(node.fontSize * 4) / 4))]
    .sort((first, second) => second - first);
  const levels = new Map(sizes.map((size, index) => [size, Math.min(3, index + 1)]));
  const byId = new Map();
  for (const candidate of candidates) {
    const band = Math.round(candidate.fontSize * 4) / 4;
    byId.set(candidate.id, levels.get(band) ?? 3);
  }
  return byId;
}

function listMarker(value) {
  const unordered = value.match(/^\s*(?:[•◦▪‣∙·]|[-*+])\s+(.+)$/u);
  if (unordered) {
    return { ordered: false, text: unordered[1] };
  }
  const ordered = value.match(/^\s*(?:\p{N}+[.)]|\(\p{N}+\))\s+(.+)$/u);
  if (ordered) {
    return { ordered: true, text: ordered[1] };
  }
  return null;
}

function materiallySameFont(first, second, bodySize) {
  return Math.abs(first.fontSize - second.fontSize) <= Math.max(0.5, 0.08 * bodySize)
    && first.fontName === second.fontName
    && first.dir === second.dir;
}

function canJoinWithinPage(previous, current, bodySize) {
  const baselineGap = current.y - previous.y;
  const maximumGap = Math.max(2.2 * bodySize, 2.2 * Math.max(previous.fontSize, current.fontSize));
  const indentTolerance = Math.max(0.75 * bodySize, 0.02 * current.pageWidth);
  return baselineGap >= -0.01
    && baselineGap <= maximumGap
    && Math.abs(current.x - previous.x) <= indentTolerance
    && materiallySameFont(previous, current, bodySize);
}

function isListContinuation(block, node, bodySize) {
  if (node.kind !== "line" || listMarker(node.text)) {
    return false;
  }
  const previous = block.lines[block.lines.length - 1];
  const baselineGap = node.y - previous.y;
  const indent = node.x - block.indent;
  return baselineGap >= 0
    && baselineGap <= 2.2 * bodySize
    && indent >= 0.5 * bodySize
    && indent <= 4 * bodySize
    && materiallySameFont(previous, node, bodySize);
}

function pageBlocks(layout, headingLevels, bodySize) {
  const blocks = [];
  let paragraph;
  const flushParagraph = () => {
    if (paragraph) {
      blocks.push(paragraph);
      paragraph = null;
    }
  };

  for (const node of layout.nodes) {
    if (node.kind === "table") {
      flushParagraph();
      blocks.push({ ...node, pageStart: node.pageIndex, pageEnd: node.pageIndex });
      continue;
    }
    const headingLevel = headingLevels.get(node.id);
    if (headingLevel) {
      flushParagraph();
      blocks.push({
        kind: "heading",
        level: headingLevel,
        text: node.text,
        line: node,
        pageStart: node.pageIndex,
        pageEnd: node.pageIndex,
      });
      continue;
    }
    const marker = listMarker(node.text);
    if (marker) {
      flushParagraph();
      blocks.push({
        kind: "listItem",
        ordered: marker.ordered,
        text: marker.text,
        lines: [{ ...node, text: marker.text }],
        indent: node.x,
        pageWidth: node.pageWidth,
        pageStart: node.pageIndex,
        pageEnd: node.pageIndex,
      });
      continue;
    }
    const previousBlock = blocks[blocks.length - 1];
    if (!paragraph && previousBlock?.kind === "listItem"
      && previousBlock.pageEnd === node.pageIndex
      && isListContinuation(previousBlock, node, bodySize)) {
      previousBlock.lines.push(node);
      continue;
    }

    if (!paragraph
      || !canJoinWithinPage(paragraph.lines[paragraph.lines.length - 1], node, bodySize)) {
      flushParagraph();
      paragraph = {
        kind: "paragraph",
        lines: [node],
        pageStart: node.pageIndex,
        pageEnd: node.pageIndex,
      };
    } else {
      paragraph.lines.push(node);
    }
  }
  flushParagraph();
  return blocks;
}

function commonLeftEdge(lines) {
  const buckets = new Map();
  for (const line of lines) {
    const bucket = Math.round(line.x * 2) / 2;
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + textWeight(line.text));
  }
  let selected = lines[0]?.x ?? 0;
  let selectedWeight = -1;
  for (const [edge, weight] of buckets) {
    if (weight > selectedWeight || (weight === selectedWeight && edge < selected)) {
      selected = edge;
      selectedWeight = weight;
    }
  }
  return selected;
}

function hyphenationGeometry(lines) {
  const commonLeft = commonLeftEdge(lines);
  let commonRight = Number.NEGATIVE_INFINITY;
  for (const line of lines) {
    commonRight = Math.max(commonRight, line.right);
  }
  return { commonLeft, commonRight };
}

function shouldRemoveHardHyphen(previousText, nextText, previousLine, nextLine, geometry, lexicon) {
  const previousMatch = previousText.match(/([\p{Ll}]+)-$/u);
  const nextMatch = nextText.match(/^([\p{Ll}]+)/u);
  if (!previousMatch || !nextMatch) {
    return false;
  }
  const joined = `${previousMatch[1]}${nextMatch[1]}`.toLocaleLowerCase("und");
  const hyphenated = `${previousMatch[1]}-${nextMatch[1]}`.toLocaleLowerCase("und");
  if (lexicon.joined.has(joined)) {
    return true;
  }
  if (lexicon.hyphenated.has(hyphenated)) {
    return false;
  }

  const columnWidth = Math.max(
    previousLine.fontSize,
    geometry.commonRight - geometry.commonLeft,
  );
  const edgeTolerance = Math.max(1.5 * previousLine.fontSize, 0.04 * columnWidth);
  const leftTolerance = Math.max(nextLine.fontSize, 0.02 * nextLine.pageWidth);
  return previousLine.right >= geometry.commonRight - edgeTolerance
    && Math.abs(nextLine.x - geometry.commonLeft) <= leftTolerance;
}

function joinLogicalLines(lines, lexicon) {
  if (lines.length === 0) {
    return "";
  }
  const geometry = hyphenationGeometry(lines);
  const pieces = [withoutSoftHyphens(lines[0].text)];
  for (let index = 1; index < lines.length; index += 1) {
    const next = withoutSoftHyphens(lines[index].text);
    const previousText = pieces[pieces.length - 1];
    if (/-$/u.test(previousText)) {
      const remove = shouldRemoveHardHyphen(
        previousText,
        next,
        lines[index - 1],
        lines[index],
        geometry,
        lexicon,
      );
      if (remove) {
        pieces[pieces.length - 1] = previousText.slice(0, -1);
      }
      pieces.push(next);
    } else {
      pieces.push(" ", next);
    }
  }
  return normalizeWhitespace(pieces.join(""));
}

function terminalLine(value) {
  return /[.!?]\s*["'’”\])}]*$/u.test(value);
}

function crossPageGeometryMatches(previous, next, bodySize) {
  const previousLast = previous.lines[previous.lines.length - 1];
  const nextFirst = next.lines[0];
  const previousRegionLeft = Number.isFinite(previousLast.layoutLeft)
    ? previousLast.layoutLeft
    : previousLast.x;
  const previousRegionRight = Number.isFinite(previousLast.layoutRight)
    ? previousLast.layoutRight
    : previousLast.right;
  const nextRegionLeft = Number.isFinite(nextFirst.layoutLeft)
    ? nextFirst.layoutLeft
    : nextFirst.x;
  const nextRegionRight = Number.isFinite(nextFirst.layoutRight)
    ? nextFirst.layoutRight
    : nextFirst.right;
  const relativeLeftDifference = Math.abs(
    previousRegionLeft / previousLast.pageWidth - nextRegionLeft / nextFirst.pageWidth,
  );
  const previousRelativeSpan = (previousRegionRight - previousRegionLeft)
    / previousLast.pageWidth;
  const nextRelativeSpan = (nextRegionRight - nextRegionLeft) / nextFirst.pageWidth;
  const relativeSpanDifference = Math.abs(previousRelativeSpan - nextRelativeSpan);
  const requiresSpanMatch = previousLast.layoutHasVerticalSplit === true
    || nextFirst.layoutHasVerticalSplit === true;
  return relativeLeftDifference <= 0.04
    && (!requiresSpanMatch || relativeSpanDifference <= 0.08)
    && materiallySameFont(previousLast, nextFirst, bodySize);
}

function canMergeCrossPage(previous, next, bodySize) {
  if (previous.kind !== "paragraph"
    || next.kind !== "paragraph"
    || previous.pageEnd + 1 !== next.pageStart
    || !crossPageGeometryMatches(previous, next, bodySize)) {
    return false;
  }
  const previousLast = previous.lines[previous.lines.length - 1];
  const hyphenEnded = /-$/u.test(previousLast.text);
  const nonTerminal = !terminalLine(previousLast.text);
  const nearlyFullWidth = previousLast.width >= 0.42 * previousLast.pageWidth;
  return hyphenEnded || (nonTerminal && nearlyFullWidth);
}

function sameListSignature(previous, next) {
  return previous.ordered === next.ordered
    && Math.abs(previous.indent / previous.pageWidth - next.indent / next.pageWidth) <= 0.03;
}

function sameTableSignature(previous, next) {
  if (previous.anchors.length !== next.anchors.length) {
    return false;
  }
  for (let index = 0; index < previous.anchors.length; index += 1) {
    if (Math.abs(previous.anchors[index] - next.anchors[index]) > 0.03) {
      return false;
    }
  }
  return true;
}

function mergeAcrossPages(blocks, bodySize) {
  const merged = [];
  for (const block of blocks) {
    const previous = merged[merged.length - 1];
    if (previous && canMergeCrossPage(previous, block, bodySize)) {
      for (const line of block.lines) {
        previous.lines.push(line);
      }
      previous.pageEnd = block.pageEnd;
      continue;
    }
    if (previous?.kind === "table"
      && block.kind === "table"
      && previous.pageEnd + 1 === block.pageStart
      && sameTableSignature(previous, block)) {
      for (const row of block.rows) {
        previous.rows.push(row);
      }
      previous.pageEnd = block.pageEnd;
      continue;
    }
    merged.push(block);
  }
  return merged;
}

const INLINE_ESCAPE = /[\\`*_[\]()<>|#~&$]/gu;

function replacementFor(character) {
  if (character === "<") {
    return "&lt;";
  }
  if (character === ">") {
    return "&gt;";
  }
  if (character === "|") {
    return "\\|";
  }
  if (character === "&") {
    return "&amp;";
  }
  if (character === "$") {
    return "&#36;";
  }
  return `\\${character}`;
}

function disarmAutolinks(value) {
  return value
    .replace(/\b(https?):\/\//giu, "$1\\://")
    .replace(/www\./giu, "www\\.")
    .replace(/(?<=\S)@(?=[^\s@]+\.)/gu, "\\@");
}

function escapeInline(value) {
  const source = withoutSoftHyphens(normalizeWhitespace(value));
  const chunks = [];
  let pieces = [];
  let lastIndex = 0;
  let escapedLength = source.length;
  const flushPieces = () => {
    if (pieces.length > 0) {
      chunks.push(pieces.join(""));
      pieces = [];
    }
  };
  INLINE_ESCAPE.lastIndex = 0;
  let match;
  while ((match = INLINE_ESCAPE.exec(source))) {
    const replacement = replacementFor(match[0]);
    pieces.push(source.slice(lastIndex, match.index), replacement);
    escapedLength += replacement.length - match[0].length;
    if (escapedLength > PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits) {
      throw new PdfToMarkdownError("markdown_limit");
    }
    if (pieces.length >= 1_024) {
      flushPieces();
    }
    lastIndex = match.index + match[0].length;
  }
  if (chunks.length > 0 || pieces.length > 0) {
    pieces.push(source.slice(lastIndex));
    flushPieces();
  }
  let escaped = chunks.length > 0 ? chunks.join("") : source;

  if (/^\+/u.test(source)) {
    escaped = `\\${escaped}`;
  } else if (/^---+/u.test(source)) {
    escaped = escaped.replace(/^-+/u, (marker) => {
      if (escaped.length + marker.length > PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits) {
        throw new PdfToMarkdownError("markdown_limit");
      }
      return marker.replaceAll("-", "\\-");
    });
  }
  escaped = disarmAutolinks(escaped);
  if (escaped.length > PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits) {
    throw new PdfToMarkdownError("markdown_limit");
  }
  return escaped;
}

function escapeListItemContent(content) {
  let escaped = escapeInline(content);
  if (/^(?:-\s*){2,}$/u.test(content)) {
    return escaped.replaceAll("-", "\\-");
  }
  if (/^-\s/u.test(content)) {
    return `\\${escaped}`;
  }
  const orderedMarker = /^(\p{N}+)\.\s/u.exec(content);
  if (orderedMarker) {
    const markerEnd = orderedMarker[1].length;
    escaped = `${escaped.slice(0, markerEnd)}\\${escaped.slice(markerEnd)}`;
  }
  return escaped;
}

class MarkdownBuilder {
  constructor() {
    this.chunks = [];
    this.pending = [];
    this.length = 0;
  }

  append(value) {
    const text = String(value);
    if (this.length + text.length > PDF_TO_MARKDOWN_LIMITS.markdownCodeUnits) {
      throw new PdfToMarkdownError("markdown_limit");
    }
    this.pending.push(text);
    this.length += text.length;
    if (this.pending.length >= 1_024) {
      this.flush();
    }
  }

  flush() {
    if (this.pending.length > 0) {
      this.chunks.push(this.pending.join(""));
      this.pending.length = 0;
    }
  }

  toString() {
    this.flush();
    return this.chunks.join("");
  }
}

function appendTableRow(builder, cells, valueFor = (cell) => cell.text) {
  let words = 0;
  builder.append("| ");
  for (let index = 0; index < cells.length; index += 1) {
    if (index > 0) {
      builder.append(" | ");
    }
    const value = valueFor(cells[index]);
    words += wordCount(value);
    builder.append(escapeInline(value));
  }
  builder.append(" |");
  return words;
}

function appendTableDelimiter(builder, columnCount) {
  builder.append("| ");
  for (let index = 0; index < columnCount; index += 1) {
    if (index > 0) {
      builder.append(" | ");
    }
    builder.append("---");
  }
  builder.append(" |");
}

function appendRenderedBlock(builder, block, lexicon) {
  if (block.kind === "heading") {
    builder.append(`${"#".repeat(block.level)} `);
    builder.append(escapeInline(block.text));
    return wordCount(block.text);
  }
  if (block.kind === "paragraph") {
    const content = joinLogicalLines(block.lines, lexicon);
    const words = wordCount(content);
    block.lines.length = 0;
    builder.append(escapeInline(content));
    return words;
  }
  if (block.kind === "listItem") {
    builder.append(`${block.ordered ? "1." : "-"} `);
    const content = joinLogicalLines(block.lines, lexicon);
    const words = wordCount(content);
    block.lines.length = 0;
    builder.append(escapeListItemContent(content));
    return words;
  }
  if (block.kind === "table") {
    const columnCount = block.rows[0]?.length ?? 0;
    let words = 0;
    let rowIndex = 0;
    if (block.headerDistinct) {
      words += appendTableRow(builder, block.rows[0]);
      rowIndex = 1;
    } else {
      appendTableRow(builder, new Array(columnCount).fill(""), () => "");
    }
    builder.append("\n");
    appendTableDelimiter(builder, columnCount);
    for (; rowIndex < block.rows.length; rowIndex += 1) {
      builder.append("\n");
      words += appendTableRow(builder, block.rows[rowIndex]);
    }
    block.rows.length = 0;
    return words;
  }
  throw new TypeError("Unknown PDF Markdown block type");
}

function blockSeparator(previous, current) {
  if (previous?.kind === "listItem" && current.kind === "listItem") {
    if (previous.pageEnd === current.pageStart
      || (previous.pageEnd + 1 === current.pageStart && sameListSignature(previous, current))) {
      return "\n";
    }
  }
  return "\n\n";
}

function renderMarkdown(blocks, lexicon) {
  const builder = new MarkdownBuilder();
  let words = 0;
  let previous;
  for (const block of blocks) {
    if (previous) {
      builder.append(blockSeparator(previous, block));
    }
    words += appendRenderedBlock(builder, block, lexicon);
    previous = block;
  }
  builder.append("\n");
  return { markdown: builder.toString(), words };
}

function normalizedTitleIdentity(value) {
  return normalizeWhitespace(value)
    .toLocaleLowerCase("und")
    .replace(/[\p{P}\p{S}]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function addMetadataTitle(blocks, title) {
  if (!title) {
    return blocks;
  }
  const firstHeading = blocks.find((block) => block.kind === "heading");
  if (firstHeading
    && normalizedTitleIdentity(firstHeading.text) === normalizedTitleIdentity(title)) {
    return blocks;
  }
  blocks.unshift({
    kind: "heading",
    level: 1,
    text: title,
    pageStart: -1,
    pageEnd: -1,
    metadata: true,
  });
  return blocks;
}

function summarize(model, blocks, pagesWithoutText, words) {
  let headings = 0;
  let listItems = 0;
  let tables = 0;
  for (const block of blocks) {
    headings += block.kind === "heading" ? 1 : 0;
    listItems += block.kind === "listItem" ? 1 : 0;
    tables += block.kind === "table" ? 1 : 0;
  }
  return Object.freeze({
    pages: model.pageCount,
    words,
    headings,
    listItems,
    tables,
    pagesWithoutText,
  });
}

function buildWarnings(pagesWithoutText, blocks, hasNonLtr) {
  const warnings = [];
  if (pagesWithoutText > 0) {
    warnings.push(pagesWithoutText === 1
      ? "1 page had no selectable text."
      : `${pagesWithoutText} pages had no selectable text.`);
  }
  if (blocks.some((block) => block.kind === "table")) {
    warnings.push("Review reconstructed tables for alignment errors.");
  }
  if (hasNonLtr) {
    warnings.push("Review right-to-left and vertical text for reading-order errors.");
  }
  warnings.push("Review non-Latin text, equations, and complex layouts for conversion errors.");
  return Object.freeze(warnings);
}

export function formatPdfAsMarkdown(sourceModel) {
  const model = cloneDocumentModel(sourceModel);
  if (model.acceptedItems === 0) {
    throw new PdfToMarkdownError("no_extractable_text");
  }

  const pagesWithoutText = model.pagesWithoutText;
  const pages = model.pages;
  const suppressed = repeatedMarginIds(pages, model.pageCount);
  const bodySize = calculateBodySize(pages, suppressed);
  const layouts = [];
  for (const page of pages) {
    layouts.push({ nodes: buildPageLayout(page, suppressed, bodySize) });
    page.rows.length = 0;
  }
  suppressed.clear();
  const headingLevels = assignHeadingLevels(layouts, bodySize);
  const blocks = [];
  for (const layout of layouts) {
    for (const block of pageBlocks(layout, headingLevels, bodySize)) {
      blocks.push(block);
    }
    layout.nodes.length = 0;
  }
  headingLevels.clear();
  const lexicon = model.lexicon;
  const merged = mergeAcrossPages(blocks, bodySize);
  blocks.length = 0;
  const titled = addMetadataTitle(merged, model.metadata.title);
  if (titled.length === 0) {
    throw new PdfToMarkdownError("no_extractable_text");
  }

  const { markdown, words } = renderMarkdown(titled, lexicon);
  const summary = summarize(model, titled, pagesWithoutText, words);
  const warnings = buildWarnings(pagesWithoutText, titled, model.hasNonLtr);
  return Object.freeze({ markdown, summary, warnings });
}
