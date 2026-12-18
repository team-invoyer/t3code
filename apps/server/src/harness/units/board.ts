// Ported from Harness `server/src/services/board.rs`: where a unit stands, read from its state
// and its last report. There are no manual moves.

export type Column = "working" | "parked" | "done" | "merged";

export type UnitEnd = "completed" | "failed" | "cancelled" | "interrupted";

const NOTE_CHARS = 140;
const NONE = [
  "no parked",
  "none",
  "parked: 0",
  "parked questions: 0",
  "0 parked",
  "parked: -",
  "parked: n/a",
  "parked questions: -",
];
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
  const at = lines.findIndex((line) => plainLine(line).toLowerCase().includes("parked"));
  if (at === -1) return [];
  const header = plainLine(lines[at]!);
  const lower = header.toLowerCase();
  if (NONE.some((phrase) => lower.includes(phrase))) return [];
  const colon = header.indexOf(":");
  const inline = colon === -1 ? "" : header.slice(colon + 1).trim();
  const items: Array<string> = [];
  for (const line of lines.slice(at + 1)) {
    const item = BULLET.exec(line.replace(/[*_`]/gu, ""))?.[1];
    if (item === undefined) break;
    items.push(item.trim());
  }
  if (items.length > 0) return items.filter((item) => !NONE.includes(item.toLowerCase()));
  if (colon !== -1) return inline === "" || /^none\.?$/iu.test(inline) ? [] : [inline];
  // "Parked 1 question: …" style without a list carries its question after the colon.
  return [header];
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
