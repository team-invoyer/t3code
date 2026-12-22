/**
 * The handoff (`internal_description`) is HTML written by agents, so it is untrusted: it is
 * reduced to plain blocks of text and no tag, attribute, script or remote load survives.
 * Ported from Harness `handoff.rs`.
 */
import type { TicketHandoff, TicketHandoffBlock } from "@t3tools/contracts/tickets";

import { parksNothing } from "../units/board.ts";

const MAX_INPUT = 300_000;
const MAX_BLOCKS = 600;
const MAX_BLOCK_CHARS = 2_000;
const HISTORY_HEADING = "SESSION HISTORY";

type Kind = TicketHandoffBlock["kind"];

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
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function parseHandoff(html: string | null): TicketHandoff {
  const all = blocks(html ?? "");
  const historyAt = all.findIndex(
    (block) => block.kind === "heading" && block.text.includes(HISTORY_HEADING),
  );
  const state = historyAt === -1 ? all : all.slice(0, historyAt);
  const listAfter = (label: string) => {
    const value = valueAfter(state, label);
    return value === null || isNone(value) ? [] : [value];
  };
  const next = valueAfter(state, "NEXT ACTION");
  return {
    blocks: all,
    parked: listAfter("Parked Questions").filter((entry) => !parksNothing(entry)),
    deviations: listAfter("Deviation Log"),
    nextAction: next === null || isNone(next) ? null : next,
    authorizationConfirmed: CONFIRMED.test(valueAfter(state, "Authorization") ?? ""),
  };
}

// "Confirmed …", "Coding-start confirmed …" or "Coding-start confirmation[:] Confirmed …"; never the
// template's "Coding-start confirmation: Confirmed / Pending / Unknown".
const CONFIRMED =
  /^(?:coding-start\s+(?:confirmation\s*[:\u2013\u2014-]?\s*)?)?confirmed\b(?!\s*\/)/iu;

function valueAfter(blocks: ReadonlyArray<TicketHandoffBlock>, label: string): string | null {
  for (const block of blocks) {
    if (block.kind === "heading" || !block.text.startsWith(`${label}:`)) continue;
    const value = block.text.slice(label.length + 1).trim();
    return value === "" ? null : value;
  }
  return null;
}

const isNone = (value: string) =>
  /^none(\s+(open|raised|parked|pending|yet|so far))?[.!]*$/iu.test(value.trim());

function blocks(input: string): Array<TicketHandoffBlock> {
  const out: Array<TicketHandoffBlock> = [];
  let rest = input.slice(0, MAX_INPUT);
  let text = "";
  let kind: Kind = "paragraph";
  let href: string | null = null;

  const flush = () => {
    const collapsed = text.split(/\s+/u).filter(Boolean).join(" ");
    text = "";
    if (collapsed !== "" && out.length < MAX_BLOCKS) {
      out.push({ kind, text: Array.from(collapsed).slice(0, MAX_BLOCK_CHARS).join("") });
    }
  };

  for (let open = rest.indexOf("<"); open !== -1; open = rest.indexOf("<")) {
    text += decode(rest.slice(0, open));
    rest = rest.slice(open);
    if (rest.startsWith("<!--")) {
      const end = rest.indexOf("-->", 4);
      rest = end === -1 ? "" : rest.slice(end + 3);
      continue;
    }
    const close = rest.indexOf(">");
    if (close === -1) {
      text += decode(rest);
      rest = "";
      break;
    }
    const tag = rest.slice(1, close);
    rest = rest.slice(close + 1);
    const closing = tag.startsWith("/");
    const name = (/^\/?([a-z0-9]*)/iu.exec(tag)?.[1] ?? "").toLowerCase();

    if (!closing && SKIPPED.has(name)) {
      const end = rest.toLowerCase().indexOf(`</${name}`);
      rest = end === -1 ? "" : rest.slice(end);
    } else if (!closing && name === "a") {
      const url = attribute(tag, "href");
      href = url !== null && /^https?:\/\//u.test(url) ? url : null;
    } else if (closing && name === "a") {
      if (href !== null && !text.includes(href)) text += ` (${href})`;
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
  text += decode(rest);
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
    const named = ENTITIES[name];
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
