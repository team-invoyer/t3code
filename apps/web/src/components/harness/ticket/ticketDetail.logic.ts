import type { HarnessTicketUnits, HarnessUnitRow } from "@t3tools/contracts/harnessUnits";
import type { TicketHandoff } from "@t3tools/contracts/tickets";

export type StagePartState = "done" | "current" | "blocked" | "future";
export type StageSegment = "done" | "current" | "blocked" | "empty";

export interface StagePart {
  readonly part: 1 | 2 | 3;
  readonly first: number;
  readonly last: number;
  readonly state: StagePartState;
  readonly segments: ReadonlyArray<{ readonly step: number; readonly state: StageSegment }>;
}

const PARTS = [
  { part: 1, first: 1, last: 5 },
  { part: 2, first: 6, last: 7 },
  { part: 3, first: 8, last: 12 },
] as const;

const BLOCKED = 13;
const VERIFIED_LIVE = 12;

/**
 * The 3-part bar for an Invoyer stage. Blocked (13) marks the stage it was blocked from, when
 * known; without it no part is marked current.
 */
export function stageParts(
  stage: number,
  stageBeforeBlock: number | null,
): ReadonlyArray<StagePart> {
  const blocked = stage === BLOCKED;
  const at = blocked ? stageBeforeBlock : stage;
  return PARTS.map(({ part, first, last }) => {
    const segments: Array<{ step: number; state: StageSegment }> = [];
    for (let step: number = first; step <= last; step++) {
      segments.push({
        step,
        state:
          at === null
            ? "empty"
            : step < at || (step === at && at === VERIFIED_LIVE)
              ? "done"
              : step === at
                ? blocked
                  ? "blocked"
                  : "current"
                : "empty",
      });
    }
    const state: StagePartState =
      at === null || at < first
        ? "future"
        : at > last || (at === VERIFIED_LIVE && last === VERIFIED_LIVE)
          ? "done"
          : blocked
            ? "blocked"
            : "current";
    return { part, first, last, state, segments };
  });
}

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

export interface ParkedQuestion {
  /** The unit that parked it, or null for one from the Invoyer handoff. */
  readonly unitTitle: string | null;
  readonly question: string;
}

/** The board's open questions; the handoff's only while the board has none for the ticket. */
export function parkedQueue(
  units: HarnessTicketUnits | null,
  handoff: TicketHandoff,
): ReadonlyArray<ParkedQuestion> {
  const fromUnits = (units?.units ?? []).flatMap((unit) =>
    unit.parked.map((question) => ({ unitTitle: unit.title, question })),
  );
  return fromUnits.length > 0
    ? fromUnits
    : handoff.parked.map((question) => ({ unitTitle: null, question }));
}

export function unitCounts(units: ReadonlyArray<HarnessUnitRow>) {
  return {
    merged: units.filter((unit) => unit.column === "merged").length,
    working: units.filter((unit) => unit.column === "working").length,
    parked: units.filter((unit) => unit.column === "parked").length,
    done: units.filter((unit) => unit.column === "done").length,
  };
}

/** A `Label: value` paragraph of the handoff's CURRENT STATE, e.g. "Authorization". */
export function handoffField(handoff: TicketHandoff, label: string): string | null {
  const prefix = `${label.toLowerCase()}:`;
  const block = handoff.blocks.find(
    (entry) => entry.kind !== "heading" && entry.text.toLowerCase().startsWith(prefix),
  );
  const value = block?.text.slice(prefix.length).trim() ?? "";
  return value === "" ? null : value;
}
