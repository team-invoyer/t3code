import { HARNESS_ARCHIVE_WS_METHODS } from "@t3tools/contracts/harnessArchive";
import { HARNESS_COUNCIL_WS_METHODS } from "@t3tools/contracts/harnessCouncil";
import { HARNESS_GATE_WS_METHODS } from "@t3tools/contracts/harnessGate";
import { HARNESS_QUESTIONS_WS_METHODS } from "@t3tools/contracts/harnessQuestions";
import { HARNESS_SESSIONS_WS_METHODS } from "@t3tools/contracts/harnessSessions";
import { HARNESS_TESTS_WS_METHODS } from "@t3tools/contracts/harnessTests";
import { HARNESS_TOOLS_WS_METHODS } from "@t3tools/contracts/harnessTools";
import { HARNESS_UNIT_WS_METHODS } from "@t3tools/contracts/harnessUnits";
import { HARNESS_WAITING_WS_METHODS } from "@t3tools/contracts/harnessWaiting";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";

import { ownerText } from "@t3tools/shared/ownerText";

/** Of a ticket the reason is an agent's; its title and its states are Invoyer's or the client's. */
const TICKET = ["blockedReason"];
/**
 * `label` and `options` go back as they are; names, addresses and hashes are no prose. A `title` is
 * the ticket's, a check's or a fault's, so `testCard` turns each.
 */
const TEST = [
  "note",
  "caption",
  "noScreenReason",
  "riskReasons",
  "do",
  "see",
  "noAddressReason",
  "decided",
  "notTested",
  "rejected",
  "severity",
  "goesLive",
  "owed",
  "steps",
  "checks",
  "text",
];

/**
 * The fields that an agent wrote and the owner only reads: they show as `ownerText`. Not here: what
 * others wrote, what goes back to an agent (`parked`, `question`, `options`), what goes out as
 * approved (a draft's `text`, a card's `description`), and HTML.
 */
const AGENT_FIELDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  [TICKET_WS_METHODS.ticketsToday]: TICKET,
  // `text` is a block of the handoff.
  [TICKET_WS_METHODS.ticketsGet]: [...TICKET, "text", "deviations", "nextAction"],
  [HARNESS_TOOLS_WS_METHODS.sessionPreview]: TICKET,
  [HARNESS_TOOLS_WS_METHODS.queueRows]: ["reason"],
  [HARNESS_TOOLS_WS_METHODS.queueStart]: ["reason"],
  [HARNESS_TOOLS_WS_METHODS.unitsBoard]: ["title", "note"],
  [HARNESS_TOOLS_WS_METHODS.scheduledList]: ["title", "note", "lastRunError"],
  [HARNESS_TOOLS_WS_METHODS.draftsList]: ["label"],
  [HARNESS_UNIT_WS_METHODS.ticket]: ["title", "note"],
  // A notice can name its chat; `waitingItems` turns the rest of its title.
  [HARNESS_WAITING_WS_METHODS.items]: ["body", "units"],
  [HARNESS_WAITING_WS_METHODS.cards]: ["label", "chain", "runningTotal"],
  [HARNESS_COUNCIL_WS_METHODS.list]: ["title", "claim", "reason", "lens"],
  [HARNESS_QUESTIONS_WS_METHODS.list]: ["threadTitle"],
  [HARNESS_TESTS_WS_METHODS.list]: TEST,
  [HARNESS_TESTS_WS_METHODS.get]: TEST,
  [HARNESS_TESTS_WS_METHODS.changes]: TEST,
  [HARNESS_SESSIONS_WS_METHODS.readyToArchive]: ["units"],
  [HARNESS_ARCHIVE_WS_METHODS.list]: ["title"],
  [HARNESS_GATE_WS_METHODS.report]: ["lastReason"],
};

type Turn = (text: string) => string;

function reworded(
  value: unknown,
  turnOf: (field: string) => Turn | null,
  turn: Turn | null,
): unknown {
  if (typeof value === "string") return turn === null ? value : turn(value);
  if (Array.isArray(value)) return value.map((entry) => reworded(entry, turnOf, turn));
  if (value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value as object).map(([key, entry]) => [
      key,
      reworded(entry, turnOf, turnOf(key)),
    ]),
  );
}

/** A method's answer as the owner reads it. */
export function ownerAnswer<A>(method: string, answer: A): A {
  const fields = AGENT_FIELDS[method];
  if (fields === undefined) return answer;
  const turnOf = (field: string) => (fields.includes(field) ? ownerText : null);
  return reworded(answer, turnOf, null) as A;
}
