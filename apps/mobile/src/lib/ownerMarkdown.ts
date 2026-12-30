import { bareToken, isSignOffToken, mayDiffer, ownerTextEdits } from "@t3tools/shared/ownerText";
import { splitMarkdownBlocks } from "@t3tools/shared/markdownStreamBlocks";

import {
  applyMarkdownEdits,
  type MarkdownEdit,
  type MarkdownNode,
  parse,
  splitLeadingBom,
} from "./markdownDocument";

/** Stands for a node whose text is not prose, so that no edit reaches across it. */
const NO_PROSE = "\uFFFC";
const HOLDS_PROSE = new Set(["paragraph", "heading", "tableCell"]);

/** The new source of every text node that an edit of its paragraph reaches. */
function rewordedNodes(root: MarkdownNode, source: string): ReadonlyMap<MarkdownNode, string> {
  const reworded = new Map<MarkdownNode, string>();
  let run: Array<{ readonly node: MarkdownNode; readonly text: string }> = [];
  const read = (node: MarkdownNode) => {
    const { start, end } = node.position ?? {};
    if (node.type === "text" && start?.offset !== undefined && end?.offset !== undefined) {
      run.push({ node, text: source.slice(start.offset, end.offset) });
    } else if (node.type === "inlineCode" && isSignOffToken(node.value)) {
      run.push({ node, text: node.value });
    } else if ("children" in node) {
      node.children.forEach(read);
    } else {
      run.push({ node, text: node.type === "break" ? "\n" : NO_PROSE });
    }
  };
  const visit = (node: MarkdownNode) => {
    if (!("children" in node)) return;
    if (!HOLDS_PROSE.has(node.type)) return node.children.forEach(visit);
    run = [];
    node.children.forEach(read);
    const edits = ownerTextEdits(run.map((part) => part.text).join(""));
    let start = 0;
    for (const { node: part, text } of run) {
      const end = start + text.length;
      let shown = "";
      let from = start;
      for (const edit of edits) {
        if (edit.end <= start || edit.start >= end) continue;
        const first = Math.max(edit.start, start);
        shown += text.slice(from - start, first - start) + (first === edit.start ? edit.text : "");
        from = Math.min(edit.end, end);
      }
      if (from > start) reworded.set(part, shown + text.slice(from - start));
      start = end;
    }
  };
  visit(root);
  return reworded;
}

function ownerBlock(markdown: string): string {
  if (!mayDiffer(markdown)) return markdown;
  const root = parse(markdown);
  const reworded = rewordedNodes(root, splitLeadingBom(markdown)[1]);
  const rewrite = (node: MarkdownNode): { edits: MarkdownEdit[]; gone: boolean } => {
    const content = reworded.get(node);
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    const children = "children" in node ? node.children.map(rewrite) : [];
    // Bold text that lost all its words would leave its asterisks behind.
    const gone = content === "" || (children.length > 0 && children.every((child) => child.gone));
    return start !== undefined && end !== undefined && (gone || content !== undefined)
      ? { edits: [{ start, end, content: content ?? "" }], gone }
      : { edits: children.flatMap((child) => child.edits), gone: false };
  };
  return applyMarkdownEdits(markdown, rewrite(root).edits);
}

const MAX_KEPT_BLOCKS = 200;
const shownBlocks = new Map<string, string>();

/** A streaming reply asks for its finished blocks again with every update. */
function keptBlock(markdown: string): string {
  let shown = shownBlocks.get(markdown);
  if (shown === undefined) {
    shown = ownerBlock(markdown);
    if (shownBlocks.size >= MAX_KEPT_BLOCKS) shownBlocks.clear();
    shownBlocks.set(markdown, shown);
  }
  return shown;
}

/**
 * An agent's Markdown with its prose as `ownerText` shows it; code and addresses stay. `byOthers`:
 * no agent wrote it, so it shows as it stands.
 */
export function ownerMarkdown(markdown: string, byOthers = false): string {
  if (byOthers || !mayDiffer(markdown)) return markdown;
  const blocks = splitMarkdownBlocks(markdown) ?? [markdown];
  // The last block still grows while a reply streams.
  const shown = blocks
    .map((block, index) => (index < blocks.length - 1 ? keptBlock : ownerBlock)(block))
    .join("");
  return shown.trim() === "" ? bareToken(markdown) : shown;
}
