import { bareToken, isSignOffToken, mayDiffer, ownerTextParts } from "@t3tools/shared/ownerText";
import { THREAD_FIND_BLOCK_TAGS } from "@t3tools/shared/threadFindBlockTags";
import type { Element, Root, RootContent, Text } from "hast";

/** Stands for an element whose text is not prose, so that no edit reaches across it. */
const NO_PROSE = "\uFFFC";
const NOT_PROSE = new Set(["pre", "svg", "script", "style", "textarea"]);

const textOf = (node: Root | RootContent, reworded?: ReadonlyMap<object, string>): string =>
  reworded?.get(node) ??
  (node.type === "text"
    ? node.value
    : "children" in node
      ? node.children.map((child) => textOf(child, reworded)).join("")
      : "");

const isProse = (node: Element) =>
  !NOT_PROSE.has(node.tagName) &&
  node.tagName !== "code" &&
  !("dataMarkdownMath" in node.properties);

/** Shows the prose of an agent's text as `ownerText` does, also where a phrase spans elements. */
export function showOwnerText(tree: Root, markdown: string): void {
  // Streaming renders often, and reading the source is quicker than reading the tree.
  if (!mayDiffer(markdown)) return;
  const reworded = new Map<RootContent, string>();
  let run: Array<{ readonly node: RootContent; readonly text: string }> = [];

  const endRun = () => {
    const shown = ownerTextParts(run.map(({ text }) => text));
    for (const [at, { node, text }] of run.entries()) {
      if (shown[at] !== text) reworded.set(node, shown[at]!);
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
    for (const [at, child] of node.children.entries()) {
      if (child.type !== "element" || child.tagName !== "br") {
        read(child);
        continue;
      }
      // The commands of a question are lines of one paragraph. Mostly the break is written after it.
      const next = node.children[at + 1];
      const isWritten = next?.type === "text" && next.value.startsWith("\n");
      run.push({ node: child, text: isWritten ? "" : "\n" });
    }
    if (isBlock) endRun();
  };
  read(tree);
  const [first] = reworded.keys();
  if (first === undefined) return;
  // A message can be nothing but its token.
  if (textOf(tree, reworded).trim() === "") reworded.set(first, bareToken(textOf(tree)));

  const write = (node: Root | Element) => {
    if (node.children.some((child) => reworded.has(child))) {
      node.children = node.children.flatMap((child): Array<Element | Text> => {
        const value = reworded.get(child);
        if (value === undefined) return [child as Element];
        return value === "" ? [] : [{ type: "text", value }];
      });
    }
    for (const child of node.children) if (child.type === "element") write(child);
  };
  write(tree);
}
