export type DescriptionBlock = { readonly kind: "paragraph" | "item"; readonly text: string };

/**
 * Invoyer fields are HTML. They are parsed into an inert document (no scripts run, nothing
 * loads) and only their text is kept, so markup from Invoyer never reaches the page.
 */
export function htmlToBlocks(html: string | null): ReadonlyArray<DescriptionBlock> {
  if (html === null || html.trim() === "") return [];
  const doc = new DOMParser().parseFromString(html, "text/html");
  const blocks: Array<DescriptionBlock> = [];
  const textOf = (node: Node) => (node.textContent ?? "").replace(/\s+/gu, " ").trim();
  const walk = (parent: Node) => {
    let inline = "";
    const flush = () => {
      const text = inline.replace(/\s+/gu, " ").trim();
      if (text !== "") blocks.push({ kind: "paragraph", text });
      inline = "";
    };
    for (const node of parent.childNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) {
        inline += node.textContent ?? "";
        continue;
      }
      const tag = (node as Element).tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "template") continue;
      if (tag === "br") {
        flush();
      } else if (tag === "li") {
        flush();
        const text = textOf(node);
        if (text !== "") blocks.push({ kind: "item", text });
      } else if (["p", "div", "ul", "ol", "h1", "h2", "h3", "h4", "blockquote"].includes(tag)) {
        flush();
        walk(node);
      } else {
        inline += node.textContent ?? "";
      }
    }
    flush();
  };
  walk(doc.body);
  return blocks;
}

/** A comment body as plain lines, one per paragraph. */
export function commentText(html: string): string {
  return htmlToBlocks(html)
    .map((block) => (block.kind === "item" ? `• ${block.text}` : block.text))
    .join("\n");
}
