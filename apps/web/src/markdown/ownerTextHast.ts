import { bareToken, isSignOffToken, mayDiffer, ownerTextEdits } from "@t3tools/shared/ownerText";
import { THREAD_FIND_BLOCK_TAGS } from "@t3tools/shared/threadFindBlockTags";
import type { Element, Root, RootContent, Text } from "hast";

type Leaf = Text | Element;

/** Stands for an element whose text is not prose, so that no edit reaches across it. */
const NO_PROSE = "\uFFFC";
const NOT_PROSE = new Set(["pre", "svg", "script", "style", "textarea"]);

const textOf = (node: Root | RootContent): string =>
  node.type === "text" ? node.value : "children" in node ? node.children.map(textOf).join("") : "";

const isProse = (node: Element) =>
  !NOT_PROSE.has(node.tagName) &&
  node.tagName !== "code" &&
  !("dataMarkdownMath" in node.properties);

/** `shown` in place of `written`, which copying and quoting read back. */
const reworded = (written: string, shown: string, isCode: boolean): Element => ({
  type: "element",
  tagName: "span",
  properties: { dataWritten: written, ...(isCode ? { dataWrittenCode: "" } : {}) },
  children: shown === "" ? [] : [{ type: "text", value: shown }],
});

/** Shows the prose of an agent's text as `ownerText` does, also where a phrase spans elements. */
export function showOwnerText(tree: Root, markdown: string): void {
  // Streaming renders often, and reading the source is quicker than reading the tree.
  if (!mayDiffer(markdown)) return;
  const pieces = new Map<RootContent, ReadonlyArray<Leaf>>();
  let run: Array<{ readonly node: Leaf; readonly text: string }> = [];

  const endRun = () => {
    const edits = ownerTextEdits(run.map((part) => part.text).join(""));
    let start = 0;
    for (const { node, text } of run) {
      const end = start + text.length;
      const shown: Array<Leaf> = [];
      let from = start;
      for (const edit of edits) {
        if (edit.end <= start || edit.start >= end) continue;
        const first = Math.max(edit.start, start);
        const last = Math.min(edit.end, end);
        if (first > from)
          shown.push({ type: "text", value: text.slice(from - start, first - start) });
        shown.push(
          reworded(
            text.slice(first - start, last - start),
            first === edit.start ? edit.text : "",
            node.type === "element",
          ),
        );
        from = last;
      }
      if (shown.length > 0) {
        if (from < end) shown.push({ type: "text", value: text.slice(from - start) });
        pieces.set(node, shown);
      }
      start = end;
    }
    run = [];
  };

  const read = (node: Root | RootContent) => {
    if (node.type === "text") return void run.push({ node, text: node.value });
    if (node.type !== "root" && node.type !== "element") return;
    if (node.type === "element") {
      if (node.tagName === "code" && isSignOffToken(textOf(node)))
        return void run.push({ node, text: textOf(node) });
      if (!isProse(node)) return void run.push({ node, text: NO_PROSE });
    }
    const isBlock = node.type === "root" || THREAD_FIND_BLOCK_TAGS.has(node.tagName);
    if (isBlock) endRun();
    for (const child of node.children) read(child);
    if (isBlock) endRun();
  };
  read(tree);
  if (pieces.size === 0) return;

  const write = (node: Root | Element) => {
    if (node.children.some((child) => pieces.has(child))) {
      node.children = node.children.flatMap(
        (child) => (pieces.get(child) as Array<Element> | undefined) ?? [child as Element],
      );
    }
    for (const child of node.children) if (child.type === "element") write(child);
  };
  write(tree);
  // A message can be nothing but its token.
  const [first] = [...pieces.values()].flat().filter((piece) => piece.type === "element");
  if (first !== undefined && textOf(tree).trim() === "") {
    first.children = [{ type: "text", value: bareToken(String(first.properties.dataWritten)) }];
  }
}
