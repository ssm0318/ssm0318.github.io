import { OMITTED_MEDIA_PREAMBLE } from "../latex-flattener/consolidator.mjs";
import { packageEditableProject } from "../latex-flattener/editable-project.mjs";
import { enclosingSourceSpan } from "../latex-flattener/source-spans.mjs";
import { insertMarkupPreamble } from "./markup.mjs";

export function compatibleProjectStructure(original, revised) {
  const originalLayout = original.result?.sourceLayout;
  const revisedLayout = revised.result?.sourceLayout;
  return Boolean(
    revised.archive && revised.result?.sourceSpans &&
    original.root === revised.root &&
    Array.isArray(originalLayout) && Array.isArray(revisedLayout) &&
    originalLayout.length === revisedLayout.length &&
    new Set(revisedLayout.map(([, target]) => target)).size === revisedLayout.length &&
    revisedLayout.every(([parent, target], index) =>
      parent === originalLayout[index][0] && target === originalLayout[index][1]) &&
    ![...(original.result.warnings ?? []), ...(revised.result.warnings ?? [])]
      .some(({ code }) => code === "circular_inclusion"),
  );
}

/** Put the already-reviewed edits back into their exact revised source locations. */
export async function createStructuredMarkedProject({ revised, marked, omitMedia }) {
  const { archive, root, result } = revised;
  const plan = marked.editPlan;
  if (!plan || !result.sourceSpans) return null;
  const editsByPath = new Map();
  function addEdit(path, edit) {
    if (!editsByPath.has(path)) editsByPath.set(path, []);
    editsByPath.get(path).push(edit);
  }

  for (const { start, end, prefix } of plan.ranges) {
    const span = enclosingSourceSpan(result.sourceSpans, start, end);
    if (!span) return null;
    const sourceStart = span.sourceStart + start - span.start;
    const original = result.mainTex.slice(start, end);
    addEdit(span.path, {
      start: sourceStart, end: sourceStart + original.length,
      original, replacement: prefix + original + "}",
    });
  }

  const mediaEdits = omitMedia ? result.mediaEdits ?? [] : [];
  const omittedMediaPaths = new Set();
  for (const { path, mediaPath, ...edit } of mediaEdits) {
    omittedMediaPaths.add(mediaPath);
    addEdit(path, edit);
  }

  const patched = new Map();
  const encoder = new TextEncoder();
  const preamble = plan.definitionBlock + (mediaEdits.length ? "\n" + OMITTED_MEDIA_PREAMBLE + "\n" : "");
  if (preamble && !editsByPath.has(root)) editsByPath.set(root, []);
  for (const [path, edits] of editsByPath) {
    const source = await archive.readText(path);
    edits.sort((a, b) => a.start - b.start);
    let cursor = 0;
    const parts = [];
    for (const { start, end, original, replacement } of edits) {
      if (start < cursor || source.slice(start, end) !== original) return null;
      parts.push(source.slice(cursor, start), replacement);
      cursor = end;
    }
    parts.push(source.slice(cursor));
    const edited = parts.join("");
    patched.set(path, encoder.encode(path === root ? insertMarkupPreamble(edited, preamble) : edited));
  }

  const project = await packageEditableProject({
    archive, root, omitMedia,
    omitMediaPaths: omittedMediaPaths,
  });
  for (const [path, bytes] of patched) {
    if (!project.files.has(path)) return null;
    project.files.set(path, bytes);
  }
  return {
    ...project,
    summary: { ...project.summary, changeMarker: marked.summary.changeMarker },
    warnings: [...marked.warnings, ...project.warnings],
  };
}
