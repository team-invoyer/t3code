import { assert, describe, it } from "@effect/vitest";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { waitsOnOwner } from "@t3tools/contracts/harnessSessions";

import { type ChatFacts, nextStepOf } from "./nextStep.ts";

const QUIET: ChatFacts = {
  request: null,
  stuck: null,
  held: null,
  running: false,
  plan: null,
  units: [],
  wrapUp: null,
  ownerActedAt: null,
  ticket: null,
  pullRequest: null,
  unit: null,
  failed: false,
  note: null,
};
const ticket = (stage: number, blockedReason: string | null = null) => ({
  code: "INVR-598",
  carried: true,
  failed: false,
  stage,
  stageLabel: "In testing",
  blockedReason,
});
const wrapUp = (ask: string | null, at = 100) => ({
  ask,
  recap: "Coding is done. The review found nothing.",
  actions: ["Start test", "Later"],
  finished: true,
  at,
});
const plan = (...statuses: ReadonlyArray<"pending" | "in_progress" | "completed">) => ({
  items: statuses.map((status, index) => ({ content: `Step ${index + 1}`, status })),
  at: 50,
});
const pullRequest = {
  number: 1,
  hold: null,
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  checksState: null,
  changedFiles: 2,
  additions: 10,
  deletions: 5,
} as const;
const questions = { request: "questions", questions: 2, signoff: null } as const;

const ASK: HarnessNextStep = {
  kind: "ask",
  ask: "Start the test now?",
  recap: "Coding is done. The review found nothing.",
  actions: ["Start test", "Later"],
  canMerge: false,
};
const MERGE: HarnessNextStep = {
  kind: "merge",
  pullRequest: 1,
  stage: 8,
  files: 2,
  lines: 15,
};
const stage = (at: number): HarnessNextStep => ({
  kind: "stage",
  stage: at,
  stageLabel: "In testing",
  failed: false,
  note: null,
});

const TABLE: ReadonlyArray<
  readonly [name: string, facts: Partial<ChatFacts>, step: HarnessNextStep, waits: boolean]
> = [
  [
    "1 something is asked, before everything else",
    { request: questions, running: true, ticket: ticket(8), pullRequest },
    { kind: "request", ...questions },
    true,
  ],
  [
    "2 stuck: held or still running, it needs the owner",
    { stuck: "Press Stop in it.", held: "limit", running: true, units: ["A"] },
    { kind: "stuck", reason: "Press Stop in it." },
    true,
  ],
  [
    "2 a sub-session as well",
    { stuck: "Press Stop in it.", unit: { reportsTo: "INVR-598" } },
    { kind: "stuck", reason: "Press Stop in it." },
    true,
  ],
  [
    "2 but what it asks comes first",
    { stuck: "Press Stop in it.", request: questions },
    { kind: "request", ...questions },
    true,
  ],
  [
    "2 held by an outage or a limit",
    { held: "limit", running: true, units: ["A"], wrapUp: wrapUp("Start the test now?") },
    { kind: "held", reason: "limit" },
    false,
  ],
  [
    "3 a turn runs, with the plan's current step",
    { running: true, plan: plan("completed", "in_progress", "pending", "pending") },
    { kind: "working", plan: { step: 2, of: 4, name: "Step 2" } },
    false,
  ],
  [
    "3 between two steps the next one counts",
    { running: true, plan: plan("completed", "pending") },
    { kind: "working", plan: { step: 2, of: 2, name: "Step 2" } },
    false,
  ],
  [
    "3 a finished plan names no step",
    { running: true, plan: plan("completed", "completed") },
    { kind: "working", plan: null },
    false,
  ],
  [
    "3 nor does one its wrap-up finished",
    { running: true, plan: plan("completed", "in_progress"), wrapUp: wrapUp("Next?") },
    { kind: "working", plan: null },
    false,
  ],
  [
    "3 a wrap-up that waited on the owner leaves the plan open",
    {
      running: true,
      plan: plan("completed", "in_progress"),
      wrapUp: { ...wrapUp("Next?"), finished: false },
    },
    { kind: "working", plan: { step: 2, of: 2, name: "Step 2" } },
    false,
  ],
  [
    "4 its sub-sessions work, even when the wrap-up asks",
    { units: ["Task A", "Task B"], wrapUp: wrapUp("Start the test now?"), ticket: ticket(6) },
    { kind: "units", titles: ["Task A", "Task B"] },
    false,
  ],
  [
    "5 the last wrap-up asks",
    { wrapUp: wrapUp("Start the test now?"), ticket: ticket(7) },
    ASK,
    true,
  ],
  [
    "5 before an open pull request, which stays mergeable",
    { wrapUp: wrapUp("Start the test now?"), ticket: ticket(8), pullRequest },
    { ...ASK, canMerge: true },
    true,
  ],
  [
    "5 but not one that builds on another",
    {
      wrapUp: wrapUp("Start the test now?"),
      ticket: ticket(8),
      pullRequest: { ...pullRequest, hold: { reason: "buildsOn", on: 2 } },
    },
    ASK,
    true,
  ],
  [
    "5 a pull request with conflicts is not offered beside the question",
    {
      wrapUp: wrapUp("Start the test now?"),
      ticket: ticket(8),
      pullRequest: { ...pullRequest, mergeability: "conflicting" },
    },
    ASK,
    true,
  ],
  [
    "5 answered since: the pull request comes next",
    {
      wrapUp: wrapUp("Start the test now?", 100),
      ownerActedAt: 101,
      ticket: ticket(8),
      pullRequest,
    },
    MERGE,
    true,
  ],
  [
    "5 a wrap-up that asks nothing is no question",
    { wrapUp: wrapUp("  "), ticket: ticket(8) },
    stage(8),
    true,
  ],
  ["6 the pull request is open at 8", { ticket: ticket(8), pullRequest }, MERGE, true],
  [
    "6 and at 10, without a size the host did not give",
    {
      ticket: ticket(10),
      pullRequest: { ...pullRequest, changedFiles: undefined, additions: undefined },
    },
    { ...MERGE, stage: 10, files: null, lines: null },
    true,
  ],
  ["6 not before 8", { ticket: ticket(7), pullRequest }, stage(7), true],
  ["6 not at 11", { ticket: ticket(11), pullRequest }, stage(11), true],
  [
    "6 not as a draft",
    { ticket: ticket(8), pullRequest: { ...pullRequest, isDraft: true } },
    stage(8),
    true,
  ],
  [
    "6 not once merged",
    { ticket: ticket(10), pullRequest: { ...pullRequest, state: "merged" } },
    stage(10),
    true,
  ],
  [
    "6 conflicts are named",
    { ticket: ticket(9), pullRequest: { ...pullRequest, mergeability: "conflicting" } },
    { kind: "mergeBlocked", pullRequest: 1, reason: "conflicts", on: null },
    true,
  ],
  [
    "6 and so are failed checks",
    { ticket: ticket(9), pullRequest: { ...pullRequest, checksState: "failing" } },
    { kind: "mergeBlocked", pullRequest: 1, reason: "checks", on: null },
    true,
  ],
  [
    "7 the ticket is blocked, whatever its pull request says",
    { ticket: ticket(13, "3 parked questions"), pullRequest },
    { kind: "unblock", reason: "3 parked questions" },
    true,
  ],
  ["8 the stage says what comes next", { ticket: ticket(5) }, stage(5), true],
  [
    "8 after a turn that failed",
    { ticket: ticket(5), failed: true },
    { ...stage(5), failed: true } as HarnessNextStep,
    true,
  ],
  [
    "8 with Resolver's word on why the chat stopped",
    { ticket: ticket(5), failed: true, note: "No account may run it now." },
    { ...stage(5), failed: true, note: "No account may run it now." } as HarnessNextStep,
    true,
  ],
  [
    "8 another chat carries the ticket",
    { ticket: { ...ticket(8), carried: false } },
    { kind: "none", recap: null, reportsTo: null },
    false,
  ],
  [
    "8 but its own pull request is still its own",
    { ticket: { ...ticket(8), carried: false }, pullRequest },
    MERGE,
    true,
  ],
  [
    "8 and it can't tell before the ticket is read",
    { ticket: { code: "INVR-598", carried: false, failed: false }, pullRequest },
    { kind: "unread", ticket: "INVR-598", failed: false },
    false,
  ],
  ["9 verified live", { ticket: ticket(12) }, { kind: "done" }, false],
  [
    "- a ticket Invoyer did not give",
    { ticket: { code: "INVR-598", carried: true, failed: true } },
    { kind: "unread", ticket: "INVR-598", failed: true },
    false,
  ],
  [
    "10 no ticket: the recap's first sentence",
    { wrapUp: wrapUp(null) },
    { kind: "none", recap: "Coding is done.", reportsTo: null },
    false,
  ],
  [
    "10 a sub-session reports to its coordinator, whatever its wrap-up asks",
    {
      unit: { reportsTo: "INVR-598" },
      wrapUp: wrapUp("Merge it?"),
      ticket: ticket(8),
      pullRequest,
    },
    { kind: "none", recap: "Coding is done.", reportsTo: "INVR-598" },
    false,
  ],
  [
    "10 a sub-session that asks something still waits on the owner",
    { unit: { reportsTo: "INVR-598" }, request: questions },
    { kind: "request", ...questions },
    true,
  ],
];

describe("nextStepOf", () => {
  it.each(TABLE)("%s", (_, facts, step, waits) => {
    const decided = nextStepOf({ ...QUIET, ...facts });
    assert.deepStrictEqual(decided, step);
    const chat = { threadId: "t", since: "2026-12-22T09:00:00.000Z", step: decided };
    assert.strictEqual(waitsOnOwner({ ...chat, asideUntil: null }), waits);
    assert.isFalse(waitsOnOwner({ ...chat, asideUntil: "2026-12-23T08:00:00.000Z" }));
  });
});
