// Ported from Harness `server/src/services/board.rs`: where a unit stands, read from its state
// and its last report. There are no manual moves.

export type Column = "working" | "parked" | "done" | "merged";

export type UnitEnd = "completed" | "failed" | "cancelled" | "interrupted";

const NOTE_CHARS = 140;
/** A "Parked…" answer that parks nothing, as the whole text after the colon or a whole item. */
const NONE = /^(?:none|nothing|no|no questions|n\/a|na|-|–|—|0)\.?$/iu;
/**
 * The line that opens the parked section, never one that merely mentions parking: "Parked…",
 * "2 parked questions:", "Questions parked:" or "Open questions (parked):".
 */
const HEADER = /^(?:\d+\s+)?parked\b|^(?:open\s+)?questions?\s*(?:\(parked\)|parked)\s*:/iu;
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+(.*\S)\s*$/u;

const clip = (text: string, chars = NOTE_CHARS) => {
  const all = Array.from(text.trim());
  return all.length <= chars ? all.join("") : `${all.slice(0, chars - 1).join("")}…`;
};

const plainLine = (line: string) =>
  line
    .replace(/[*_`]/gu, "")
    .replace(/^[\s#>•-]+/u, "")
    .replace(/[\s#>•-]+$/u, "");

/**
 * The questions a report parks: the text after a "Parked…:" line, and the list items under it.
 * A report that says there are none parks nothing.
 */
export function parkedQuestions(report: string | null): ReadonlyArray<string> {
  if (report === null) return [];
  const lines = report.split(/\r?\n/u);
  const at = lines.findIndex((line) => HEADER.test(plainLine(line)));
  if (at === -1) return [];
  const header = plainLine(lines[at]!);
  const colon = header.indexOf(":");
  const inline = colon === -1 ? "" : header.slice(colon + 1).trim();
  if (NONE.test(inline)) return [];
  const items: Array<string> = [];
  for (const line of lines.slice(at + 1)) {
    const item = BULLET.exec(line.replace(/[*_`]/gu, ""))?.[1];
    if (item === undefined) break;
    items.push(item.trim());
  }
  if (items.length > 0) return items.filter((item) => !NONE.test(item));
  if (colon !== -1) return inline === "" ? [] : [inline];
  // "Parked 2 questions" without a list still says something waits; a bare heading does not.
  return /\b[1-9]\d*\b/u.test(header) ? [header] : [];
}

/** The column and its one-line note, as the board shows it. */
export function column(input: {
  readonly working: boolean;
  readonly queued: boolean;
  readonly end: UnitEnd | null;
  readonly report: string | null;
  readonly merged: boolean;
}): { readonly column: Column; readonly note: string } {
  const report = input.report?.trim() || null;
  const firstLine = report?.split(/\r?\n/u).find((line) => line.trim() !== "") ?? "";
  if (input.merged) return { column: "merged", note: "merged into the coordinator's branch" };
  if (input.queued) return { column: "working", note: "queued: another unit works in this folder" };
  if (input.working || input.end === null) {
    return { column: "working", note: report === null ? "working" : clip(firstLine) };
  }
  if (input.end === "interrupted") {
    return { column: "parked", note: "its process ended in the middle of a turn" };
  }
  const parked = parkedQuestions(report);
  if (parked.length > 0) return { column: "parked", note: clip(`Parked: ${parked.join("; ")}`) };
  if (report === null) return { column: "parked", note: `${input.end} without a report` };
  return { column: "done", note: clip(firstLine) };
}
