/** Map exact, unmodified spans back to source-file character offsets. */
export function appendSourceSpan(spans, span, offset = 0) {
  if (span.start >= span.end) return;
  const start = span.start + offset;
  const end = span.end + offset;
  const last = spans.at(-1);
  if (last?.path === span.path && last.end === start &&
    last.sourceStart + last.end - last.start === span.sourceStart) {
    last.end = end;
  } else {
    spans.push({ start, end, path: span.path, sourceStart: span.sourceStart });
  }
}

/** Rebase only unchanged spans after ordered inserts or replacements. */
export function rebaseSourceSpans(spans, edits, textLength) {
  if (!edits.length) return spans;
  const result = [];
  let index = 0;
  let cursor = 0;
  let shift = 0;
  function copyThrough(end) {
    while (index < spans.length && spans[index].start < end) {
      const span = spans[index];
      const start = Math.max(span.start, cursor);
      appendSourceSpan(result, {
        ...span,
        start,
        end: Math.min(span.end, end),
        sourceStart: span.sourceStart + start - span.start,
      }, shift);
      if (span.end > end) break;
      index += 1;
    }
  }
  for (const { start, end, length } of edits) {
    copyThrough(start);
    cursor = end;
    shift += length - (end - start);
  }
  copyThrough(textLength);
  return result;
}

export function enclosingSourceSpan(spans, start, end) {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (spans[middle].end <= start) low = middle + 1;
    else high = middle;
  }
  const span = spans[low];
  return span && span.start <= start && end <= span.end ? span : null;
}
