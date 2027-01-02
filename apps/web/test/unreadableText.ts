interface Words {
  readonly text: string;
  readonly lines: ReadonlyArray<DOMRect>;
}

/** Whether `element` ends its own line of inline text with "…". */
const endsWithDots = (element: Element, style: CSSStyleDeclaration, words: Element) => {
  if (style.textOverflow !== "ellipsis") return false;
  for (let at: Element | null = words; at !== null && at !== element; at = at.parentElement)
    if (getComputedStyle(at).display !== "inline") return false;
  return true;
};

const isDrawn = (style: CSSStyleDeclaration) =>
  style.display !== "inline" &&
  (style.backgroundColor !== "rgba(0, 0, 0, 0)" || Number.parseFloat(style.borderRightWidth) > 0);

/** The part of each line that shows, and what is wrong with it. */
function shownWords(
  node: Text,
): { readonly words: Words; readonly faults: ReadonlySet<string> } | null {
  const text = node.data.replace(/\s+/gu, " ").trim();
  const parent = node.parentElement;
  if (text === "" || parent === null) return null;
  if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  const range = document.createRange();
  range.selectNodeContents(node);
  let lines = [...range.getClientRects()].filter(({ width, height }) => width > 0 && height > 0);
  const faults = new Set<string>();
  const rows = new Set(lines.map(({ top }) => Math.round(top))).size;
  if (rows > 1 && parent.closest("button, [role=radio]") !== null) faults.add("broken button");
  for (let at: Element | null = parent; at !== null; at = at.parentElement) {
    const style = getComputedStyle(at);
    const box = at.getBoundingClientRect();
    if (style.overflowX === "visible" && style.overflowY === "visible") {
      const isOut = lines.some(
        (line) =>
          line.right > box.right + 1 || line.left < box.left - 1 || line.bottom > box.bottom + 1,
      );
      if (isOut && isDrawn(style)) faults.add("outside its box");
      continue;
    }
    // Only there for a screen reader.
    if (box.width <= 1) return null;
    const dotted = endsWithDots(at, style, parent);
    const scrolls = at.closest("pre, textarea, [contenteditable]") !== null;
    lines = lines.flatMap((line) => {
      if (!dotted && !scrolls && (line.left < box.left - 1 || line.right > box.right + 1))
        faults.add("cut");
      const [left, right] = [Math.max(line.left, box.left), Math.min(line.right, box.right)];
      const [top, bottom] = [Math.max(line.top, box.top), Math.min(line.bottom, box.bottom)];
      return right > left && bottom > top
        ? [new DOMRect(left, top, right - left, bottom - top)]
        : [];
    });
  }
  return lines.length === 0 ? null : { words: { text, lines }, faults };
}

const overlap = (a: DOMRect, b: DOMRect) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4;

/** What the owner can't read in `root`: words that are cut, broken, outside their box or on others. */
export function unreadableText(root: Element): ReadonlyArray<string> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const all: Array<Words> = [];
  const found: Array<string> = [];
  while (walker.nextNode()) {
    const shown = shownWords(walker.currentNode as Text);
    if (shown === null) continue;
    for (const fault of shown.faults) found.push(`${fault}: ${shown.words.text.slice(0, 60)}`);
    for (const other of all)
      if (other.lines.some((a) => shown.words.lines.some((b) => overlap(a, b))))
        found.push(`on each other: ${other.text.slice(0, 40)} / ${shown.words.text.slice(0, 40)}`);
    all.push(shown.words);
  }
  return found;
}
