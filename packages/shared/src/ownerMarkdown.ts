import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { splitMarkdownBlocks } from "./markdownStreamBlocks.ts";
import { remarkKeepWindowsProsePaths } from "./markdownWindowsPaths.ts";
import {
  applyOwnerTextEdits,
  bareToken,
  isSignOffToken,
  mayDiffer,
  type OwnerTextEdit,
  ownerTextParts,
  withoutTokens,
} from "./ownerText.ts";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkKeepWindowsProsePaths);

/** Stands for a node whose text is not prose, so that no edit reaches across it. */
const NO_PROSE = "\uFFFC";
const HOLDS_PROSE = new Set(["paragraph", "heading", "tableCell"]);

/** The new source of every text node that an edit of its paragraph reaches. */
function rewordedNodes(root: Nodes, source: string): ReadonlyMap<Nodes, string> {
  const reworded = new Map<Nodes, string>();
  let run: Array<{ readonly node: Nodes; readonly text: string }> = [];
  const read = (node: Nodes) => {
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
  const visit = (node: Nodes) => {
    if (!("children" in node)) return;
    if (!HOLDS_PROSE.has(node.type)) return node.children.forEach(visit);
    run = [];
    node.children.forEach(read);
    const shown = ownerTextParts(run.map(({ text }) => text));
    for (const [at, { node: part, text }] of run.entries()) {
      if (shown[at] !== text) reworded.set(part, shown[at]!);
    }
  };
  visit(root);
  return reworded;
}

function ownerBlock(markdown: string): string {
  if (!mayDiffer(markdown)) return markdown;
  const root = parser.parse(markdown);
  const reworded = rewordedNodes(root, markdown);
  /** A part that no screen draws, such as a comment or the title of a link. */
  const undrawn = (start: number, end: number): ReadonlyArray<OwnerTextEdit> => {
    const text = withoutTokens(markdown.slice(start, end));
    return text.length === end - start ? [] : [{ start, end, text }];
  };
  const rewrite = (node: Nodes): { edits: ReadonlyArray<OwnerTextEdit>; gone: boolean } => {
    const start = node.position?.start.offset ?? 0;
    const end = node.position?.end.offset ?? 0;
    const content = reworded.get(node);
    if (content !== undefined) {
      return { edits: [{ start, end, text: content }], gone: content === "" };
    }
    if (node.type === "text" || node.type === "inlineCode") return { edits: [], gone: false };
    if (node.type === "code") {
      const line = markdown.indexOf("\n", start);
      const isFenced = /^[`~]/u.test(markdown.slice(start));
      return { edits: isFenced ? undrawn(start, line === -1 ? end : line) : [], gone: false };
    }
    if (!("children" in node)) return { edits: undrawn(start, end), gone: false };
    const children = node.children.map(rewrite);
    // Bold text that lost all its words would leave its asterisks behind.
    if (children.length > 0 && children.every((child) => child.gone)) {
      return { edits: [{ start, end, text: "" }], gone: true };
    }
    const edits: Array<OwnerTextEdit> = [];
    let from = start;
    for (const [index, child] of node.children.entries()) {
      edits.push(...undrawn(from, child.position?.start.offset ?? from), ...children[index]!.edits);
      from = child.position?.end.offset ?? from;
    }
    return { edits: [...edits, ...undrawn(from, end)], gone: false };
  };
  return applyOwnerTextEdits(markdown, rewrite(root).edits);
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
 * An agent's Markdown with its prose as `ownerText` shows it; code and addresses stay. This is also
 * what goes on the clipboard, into a quote or a citation: nothing the owner did not see. `byOthers`:
 * no agent wrote it, so it stays as it stands.
 */
export function ownerMarkdown(markdown: string, byOthers = false): string {
  if (byOthers || !mayDiffer(markdown)) return markdown;
  // The parser counts its places without a byte order mark.
  const written = markdown.replace(/^\uFEFF/u, "");
  const blocks = splitMarkdownBlocks(written) ?? [written];
  // The last block still grows while a reply streams.
  const shown = blocks
    .map((block, index) => (index < blocks.length - 1 ? keptBlock : ownerBlock)(block))
    .join("");
  return shown.trim() === "" ? bareToken(written) : shown;
}
