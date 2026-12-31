// Ported from Harness `server/src/services/board.rs`: where a unit stands, read from its state
// and its last report. There are no manual moves.

export type Column = "working" | "parked" | "done" | "merged";

export type UnitEnd = "completed" | "failed" | "cancelled" | "interrupted";

const NOTE_CHARS = 140;
const PLAN_TOPIC = String.raw`(?:rulings|decisions|deviations)`;
/** What reports write next to the parked line: "Deviations:", "Decisions and rulings made:". */
const PLAN_LABEL = String.raw`${PLAN_TOPIC}(?:\s*(?:\/|&|,|and)\s*${PLAN_TOPIC})*(?:\s+(?:made|taken|from the plan))?\s*:`;
/** "none" and its like as a complete statement, alone or with decisions and deviations behind it. */
const NONE = new RegExp(
  String.raw`^(?:none|nothing(?: parked)?|no(?: (?:open |parked )?questions)?|n\/a|na|-|0)` +
    String.raw`(?:[\s.!]*|\s*[.,;!-]+\s*(${PLAN_LABEL}.*|(?:no ${PLAN_TOPIC}[\s.,;!]*)+))$`,
  "isu",
);
const PLAN_ITEM = new RegExp(`^${PLAN_LABEL}(.*)$`, "isu");
/** Text behind "none" that still asks: a lost question is worse than a false one. */
const ASKS = /\?|\b(?:questions?|parked)\b/iu;
/** "ANSWERED 2026-12-22 by …", alone or behind "none open."; never "Answered questions do not …". */
const ANSWERED =
  /^(?:(?:none|nothing|no questions?)(?: open)?\s*[.,;:-]+\s*)?(?:all )?answered(?=\s*(?:[:.,;(-]|$|\d{4}-|(?:by|on)\b))(.*)$/isu;
const NONE_OPEN =
  /\b(?:none|nothing|no questions?)(?: is| are)?(?: still)? open\b|\bno open questions?\b/giu;
/** An answered entry that may still ask something beside its answers. */
const STILL_ASKS =
  /\?\s*$|\b(?:open|unanswered|undecided|pending|parked|waiting|waits)\b|\bnot (?:yet )?answered\b|\b(?:question|options|recommendation)\s*:|\b\d+ of \d+\b/iu;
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

/** The first line that says something, as long as a row can show; null without one. */
export const firstLine = (text: string | null | undefined): string | null =>
  clip(text?.split(/\r?\n/u).find((line) => line.trim() !== "") ?? "") || null;

/**
 * What the engine writes for a task that ended before its agent wrote anything (`resultOfRun`): this
 * sentence, behind a note about its model if there is one, and before the reason.
 */
const WITHOUT_A_WORD =
  /^(?:Requested model [^\n]+; the provider reported running [^\n]+\.\n\n)?Child task ended with status [a-z_]+\.(?:\n\n|$)/u;

/** The report its agent wrote, if any. */
export const ownReport = (report: string | null): string | null =>
  report === null || WITHOUT_A_WORD.test(report) ? null : report;

const plainLine = (line: string) =>
  line
    .replace(/[*_`]/gu, "")
    .replace(/^[\s#>•-]+/u, "")
    .replace(/[\s#>•-]+$/u, "");

const plainDashes = (entry: string) => entry.trim().replace(/[–—]/gu, "-");

/** An entry that says nothing is parked, whatever it adds about decisions or deviations. */
function saysNone(entry: string): boolean {
  const none = NONE.exec(plainDashes(entry));
  return none !== null && !ASKS.test(none[1] ?? "");
}

function saysAnswered(entry: string): boolean {
  const answers = ANSWERED.exec(plainDashes(entry))?.[1];
  return answers !== undefined && !STILL_ASKS.test(answers.replace(NONE_OPEN, ""));
}

/** An entry that leaves nothing for the owner to answer: none parked, or all answered. */
export const parksNothing = (entry: string): boolean => saysNone(entry) || saysAnswered(entry);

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
  if (saysNone(inline)) return [];
  const items: Array<string> = [];
  for (const line of lines.slice(at + 1)) {
    const item = BULLET.exec(line.replace(/[*_`]/gu, ""))?.[1];
    if (item === undefined) break;
    // "Deviations: none." is the report's next line, not a second question.
    if (parksNothing(PLAN_ITEM.exec(item)?.[1] ?? "")) continue;
    items.push(item.trim());
  }
  if (items.length > 0) {
    const asked = inline.includes("?") && !saysAnswered(inline) ? [inline] : [];
    return [...asked, ...items.filter((item) => !parksNothing(item))];
  }
  if (colon !== -1) return inline === "" || saysAnswered(inline) ? [] : [inline];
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
  const report = ownReport(input.report)?.trim() || null;
  if (input.merged) return { column: "merged", note: "merged into the coordinator's branch" };
  if (input.queued) return { column: "working", note: "queued: another unit works in this folder" };
  if (input.working || input.end === null) {
    return { column: "working", note: firstLine(report) ?? "working" };
  }
  if (report === null && (input.end === "cancelled" || input.end === "interrupted")) {
    return { column: "parked", note: "stopped" };
  }
  if (input.end === "interrupted") {
    return { column: "parked", note: "its process ended in the middle of a turn" };
  }
  const parked = parkedQuestions(report);
  if (parked.length > 0) return { column: "parked", note: clip(`Parked: ${parked.join("; ")}`) };
  const note = firstLine(report);
  if (note === null) return { column: "parked", note: `${input.end} without a report` };
  return { column: "done", note };
}
