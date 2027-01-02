export interface HtmlTextBlock {
  readonly kind: "heading" | "paragraph" | "item";
  readonly text: string;
}

const MAX_INPUT = 300_000;
const MAX_BLOCKS = 600;
const MAX_BLOCK_CHARS = 2_000;
/** What comes after so much of a block is cut off, so nothing is looked up in it any more. */
const MAX_READ_BLOCK = 10 * MAX_BLOCK_CHARS;

const SKIPPED = new Set(["script", "style", "template", "iframe", "object"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BREAKS = new Set(["p", "div", "br", "ul", "ol", "tr", "table", "blockquote", "pre", "hr"]);
const CLOSERS = new Set([
  ...HEADINGS,
  "li",
  "p",
  "div",
  "ul",
  "ol",
  "tr",
  "table",
  "blockquote",
  "pre",
]);
const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["ndash", "\u2013"],
  // oxlint-disable-next-line t3code/no-em-dash-copy -- the character the entity stands for
  ["mdash", "\u2014"],
  ["hellip", "…"],
  ["euro", "€"],
  ["bdquo", "„"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["laquo", "«"],
  ["raquo", "»"],
  ["rsquo", "’"],
  ["lsquo", "‘"],
  ["sbquo", "‚"],
  ["Scaron", "Š"],
  ["scaron", "š"],
  ["times", "×"],
  ["deg", "°"],
]);

/** Untrusted HTML to plain text blocks: no tag, attribute or script survives. */
export function htmlTextBlocks(html: string): ReadonlyArray<HtmlTextBlock> {
  const input = html.slice(0, MAX_INPUT);
  const out: Array<HtmlTextBlock> = [];
  let at = 0;
  let text = "";
  let kind: HtmlTextBlock["kind"] = "paragraph";
  let href: string | null = null;

  const flush = () => {
    const collapsed = text.split(/\s+/u).filter(Boolean).join(" ");
    text = "";
    if (collapsed !== "" && out.length < MAX_BLOCKS) {
      out.push({ kind, text: Array.from(collapsed).slice(0, MAX_BLOCK_CHARS).join("") });
    }
  };

  for (let open = input.indexOf("<"); open !== -1; open = input.indexOf("<", at)) {
    text += decode(input.slice(at, open));
    if (input.startsWith("<!--", open)) {
      const end = input.indexOf("-->", open + 4);
      at = end === -1 ? input.length : end + 3;
      continue;
    }
    const close = input.indexOf(">", open);
    if (close === -1) {
      at = open;
      break;
    }
    const tag = input.slice(open + 1, close);
    at = close + 1;
    const closing = tag.startsWith("/");
    const name = (/^\/?([a-z0-9]*)/iu.exec(tag)?.[1] ?? "").toLowerCase();

    if (!closing && SKIPPED.has(name)) {
      const end = new RegExp(`</${name}`, "gi");
      end.lastIndex = at;
      at = end.exec(input)?.index ?? input.length;
    } else if (!closing && name === "a") {
      const url = attribute(tag, "href");
      href = url !== null && /^https?:\/\//u.test(url) ? url : null;
    } else if (closing && name === "a") {
      if (href !== null && (text.length > MAX_READ_BLOCK || !text.includes(href))) {
        text += ` (${href})`;
      }
      href = null;
    } else if (!closing && HEADINGS.has(name)) {
      flush();
      kind = "heading";
    } else if (!closing && name === "li") {
      flush();
      kind = "item";
    } else if (!closing && BREAKS.has(name)) {
      flush();
      kind = "paragraph";
    } else if (closing && CLOSERS.has(name)) {
      flush();
      kind = "paragraph";
    }
  }
  text += decode(input.slice(at));
  flush();
  return out;
}

function attribute(tag: string, name: string): string | null {
  const at = tag.toLowerCase().indexOf(`${name}=`);
  if (at === -1) return null;
  const value = tag.slice(at + name.length + 1);
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return null;
  const end = value.indexOf(quote, 1);
  return end === -1 ? null : decode(value.slice(1, end));
}

function decode(input: string): string {
  return input.replace(/&([#a-z0-9]{1,7});/giu, (whole, name: string) => {
    const named = ENTITIES.get(name);
    if (named !== undefined) return named;
    if (!name.startsWith("#")) return whole;
    const hex = /^#x/iu.test(name);
    const digits = name.slice(hex ? 2 : 1);
    if (!(hex ? /^[0-9a-f]+$/iu : /^[0-9]+$/u).test(digits)) return whole;
    const code = Number.parseInt(digits, hex ? 16 : 10);
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : whole;
  });
}
