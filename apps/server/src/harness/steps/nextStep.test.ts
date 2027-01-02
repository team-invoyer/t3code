import { assert, describe, it } from "@effect/vitest";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { waitsOnOwner } from "@t3tools/contracts/harnessSessions";

import { type ChatFacts, nextStepOf } from "./nextStep.ts";

const QUIET: ChatFacts = {
  request: null,
  stuck: null,
  carried: null,
  held: null,
  running: false,
  background: null,
  plan: null,
  units: [],
  unitsRest: false,
  wrapUp: null,
  ownerActedAt: null,
  ticket: null,
  pullRequest: null,
  unit: null,
  live: null,
  test: null,
  heldChecks: null,
  failed: false,
  note: null,
};
const ticket = (stage: number, blockedReason: string | null = null) => ({
  code: "JKLM-598",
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
const MAC_B = { computer: "Mac B", running: false };
const CHECKS = { text: "Its checks failed.", next: "The chat asks again." };
const tested = (
  word: NonNullable<ChatFacts["test"]>["word"],
  rest: Partial<NonNullable<ChatFacts["test"]>> = {},
): ChatFacts["test"] => ({ word, liveBad: null, notLive: null, commandsWait: false, ...rest });
const BROKEN = tested("goesLive", { liveBad: { note: "The page answers with an error." } });
const ERROR = { liveBroken: { why: "The page answers with an error." } } as const;
const STOPPED = { liveStopped: { computer: "Mac B", command: "php artisan migrate" } } as const;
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
    { stuck: "Press Stop in it.", unit: { reportsTo: "JKLM-598" } },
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
    { kind: "working", plan: { step: 2, of: 4, name: "Step 2", next: "Step 3" } },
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
    {
      running: true,
      plan: plan("completed", "in_progress"),
      wrapUp: wrapUp("Next?"),
      ownerActedAt: 101,
    },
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
    "4 and it says where its own plan goes on",
    { units: ["Task A"], plan: plan("completed", "in_progress", "pending") },
    {
      kind: "units",
      titles: ["Task A"],
      plan: { step: 2, of: 3, name: "Step 2", next: "Step 3" },
    },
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
    "8 merged by the owner's answer: not the test is left, but shipping",
    {
      ticket: ticket(8),
      pullRequest: { ...pullRequest, state: "merged" },
      test: tested("goesLive"),
    },
    {
      ...stage(8),
      merged: true,
      why: "It is merged.",
    } as HarnessNextStep,
    true,
  ],
  [
    "8 merged, and why its chat failed for good is said first",
    {
      ticket: ticket(8),
      pullRequest: { ...pullRequest, state: "merged" },
      test: tested("works"),
      failed: true,
      note: "Out of memory.",
    },
    { ...stage(8), merged: true, failed: true, note: "Out of memory." } as HarnessNextStep,
    true,
  ],
  [
    "8 but a test after the merge is a test",
    {
      ticket: ticket(8),
      pullRequest: { ...pullRequest, state: "merged" },
      test: tested(null),
    },
    stage(8),
    true,
  ],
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
    { ticket: { code: "JKLM-598", carried: false, failed: false }, pullRequest },
    { kind: "unread", ticket: "JKLM-598", failed: false },
    false,
  ],
  [
    "8 but another computer is at its live step: nothing is the owner's",
    { ticket: ticket(11), live: { ...MAC_B, running: true }, wrapUp: wrapUp(null) },
    {
      kind: "none",
      recap: "Coding is done.",
      reportsTo: null,
      waitsFor: { computer: "Mac B", running: true },
    },
    false,
  ],
  [
    "6 nor is the merge, which waits for that computer too",
    { ticket: ticket(10), live: MAC_B, pullRequest },
    { kind: "none", recap: null, reportsTo: null, waitsFor: MAC_B },
    false,
  ],
  [
    "6 also in another chat with that pull request, which says nothing of it",
    { ticket: { ...ticket(10), carried: false }, live: MAC_B, pullRequest },
    { kind: "none", recap: null, reportsTo: null },
    false,
  ],
  [
    "1 a question comes to the owner meanwhile",
    { live: MAC_B, ticket: ticket(11), request: questions },
    { kind: "request", ...questions },
    true,
  ],
  [
    "5 so does what its wrap-up asks",
    { live: MAC_B, ticket: ticket(11), wrapUp: wrapUp(ASK.ask) },
    ASK,
    true,
  ],
  [
    "6 so does a pull request that computer can't merge",
    {
      live: MAC_B,
      ticket: ticket(10),
      pullRequest: { ...pullRequest, mergeability: "conflicting" },
    },
    { kind: "mergeBlocked", pullRequest: 1, reason: "conflicts", on: null },
    true,
  ],
  [
    "7 so does a blocked ticket",
    { live: MAC_B, ticket: ticket(13, "No key") },
    { kind: "unblock", reason: "No key" },
    true,
  ],
  [
    "6 a ticket with a test is merged by its question alone",
    { ticket: ticket(10), pullRequest, test: tested(null) },
    stage(10),
    true,
  ],
  [
    "6 but what keeps its pull request from being merged is still said",
    {
      ticket: ticket(10),
      pullRequest: { ...pullRequest, checksState: "failing" },
      test: tested(null),
    },
    { kind: "mergeBlocked", pullRequest: 1, reason: "checks", on: null },
    true,
  ],
  [
    "8 after Not right the chat goes on fixing",
    { ticket: ticket(8), pullRequest, test: tested("notRight") },
    { ...stage(8), test: "notRight" } as HarnessNextStep,
    true,
  ],
  [
    "8 the owner parked it: it does not wait on them",
    {
      ticket: ticket(9),
      pullRequest: { ...pullRequest, checksState: "failing" },
      test: tested("parked"),
      wrapUp: wrapUp(null),
    },
    { kind: "none", recap: "Coding is done.", reportsTo: null, parked: true },
    false,
  ],
  [
    "8 parked, in another chat on the ticket",
    {
      ticket: { ...ticket(9), carried: false },
      pullRequest,
      test: tested("parked"),
    },
    { kind: "none", recap: null, reportsTo: null },
    false,
  ],
  [
    "5 parked, but the chat asks something since",
    { ticket: ticket(9), test: tested("parked"), wrapUp: wrapUp(ASK.ask) },
    ASK,
    true,
  ],
  [
    "8 the check of the live version failed",
    { ticket: ticket(11), test: tested("goesLive", { liveBad: { note: null } }) },
    { ...stage(11), test: "liveBad", liveBroken: { why: null } } as HarnessNextStep,
    true,
  ],
  [
    "8 and what failed, in the words of who looked",
    {
      ticket: ticket(11),
      test: tested("goesLive", { liveBad: { note: "The page answers with an error." } }),
    },
    {
      ...stage(11),
      test: "liveBad",
      why: "The page answers with an error.",
      liveBroken: { why: "The page answers with an error." },
    } as HarnessNextStep,
    true,
  ],
  [
    "8 the live version was checked: the owner's look is left, in the words of who looked",
    {
      ticket: ticket(11),
      test: tested("goesLive", { liveGood: { note: "The page needs a sign-in.", at: 90 } }),
    },
    { ...stage(11), look: { what: "The page needs a sign-in." } } as HarnessNextStep,
    true,
  ],
  [
    "8 or of the chat, when it said something since",
    {
      ticket: ticket(11),
      test: tested("goesLive", { liveGood: { note: "The page needs a sign-in.", at: 90 } }),
      wrapUp: wrapUp(null),
    },
    { ...stage(11), look: { what: wrapUp(null).recap } } as HarnessNextStep,
    true,
  ],
  [
    "8 not after a turn that failed",
    {
      ticket: ticket(11),
      test: tested("goesLive", { liveGood: { note: null, at: 90 } }),
      failed: true,
    },
    { ...stage(11), failed: true } as HarnessNextStep,
    true,
  ],
  [
    "8 nor before it is shipped",
    { ticket: ticket(10), test: tested("goesLive", { liveGood: { note: null, at: 90 } }) },
    stage(10),
    true,
  ],
  [
    "4 nor while a sub-session works",
    {
      ticket: ticket(11),
      test: tested("goesLive", { liveGood: { note: null, at: 90 } }),
      units: ["Cart"],
    },
    { kind: "units", titles: ["Cart"] },
    false,
  ],
  [
    "7 the ticket is blocked with it: the live version is still broken",
    { ticket: ticket(13, "The live check failed"), test: BROKEN },
    { kind: "unblock", reason: "The live check failed", ...ERROR },
    true,
  ],
  [
    "5 so it is while the chat asks how to go on",
    { ticket: ticket(13), test: BROKEN, wrapUp: wrapUp(ASK.ask) },
    { ...ASK, ...ERROR } as HarnessNextStep,
    true,
  ],
  [
    "1 or asks with a card",
    { request: questions, ticket: ticket(11), test: BROKEN },
    { kind: "request", ...questions, ...ERROR },
    true,
  ],
  [
    "4 and while it works on it",
    { running: true, ticket: ticket(6), test: BROKEN },
    { kind: "working", plan: null, ...ERROR },
    false,
  ],
  [
    "9 but not once the ticket is verified live",
    { ticket: ticket(12), test: BROKEN },
    { kind: "done" },
    false,
  ],
  [
    "10 nor in another chat on the ticket",
    { running: true, ticket: { ...ticket(11), carried: false }, test: BROKEN },
    { kind: "working", plan: null },
    false,
  ],
  [
    "10 nor in a sub-session",
    { running: true, ticket: ticket(11), unit: { reportsTo: "JKLM-598" }, test: BROKEN },
    { kind: "working", plan: null },
    false,
  ],
  [
    "4 their OK put nothing live: the chat works, and says on what",
    { running: true, ticket: ticket(9), test: tested(null, { notLive: CHECKS }) },
    { kind: "working", plan: null, why: "Its checks failed. The chat asks again." },
    false,
  ],
  [
    "8 the chat stopped before that: what the host says of its pull request is no step beside it",
    {
      ticket: ticket(9),
      pullRequest: { ...pullRequest, checksState: "failing" },
      test: tested(null, { notLive: CHECKS }),
    },
    // It does nothing more about it by itself.
    { ...stage(9), why: "Its checks failed." } as HarnessNextStep,
    true,
  ],
  [
    "8 but no longer once somebody merged it",
    {
      ticket: ticket(9),
      pullRequest: { ...pullRequest, state: "merged" },
      test: tested(null, { notLive: CHECKS }),
    },
    stage(9),
    true,
  ],
  [
    "8 merged, and its commands taken back",
    { ticket: ticket(11), test: tested("parked", { commandsWait: true }) },
    { kind: "none", recap: null, reportsTo: null, commandsWait: true },
    false,
  ],
  [
    "1 an answer that waits for checks is not asked for again",
    { request: null, running: true, heldChecks: 7, ticket: ticket(9) },
    { kind: "none", recap: null, reportsTo: null, waitsForChecks: 7 },
    false,
  ],
  [
    "6 nor is a merge while the checks run",
    { ticket: ticket(9), pullRequest: { ...pullRequest, checksState: "pending" } },
    { kind: "none", recap: null, reportsTo: null, waitsForChecks: 1 },
    false,
  ],
  [
    "8 so does a turn that failed",
    { live: MAC_B, ticket: ticket(11), failed: true },
    { ...stage(11), failed: true } as HarnessNextStep,
    true,
  ],
  ["9 verified live", { ticket: ticket(12) }, { kind: "done" }, false],
  [
    "0 its live step stopped at a command nobody allowed: that stands on whatever comes next",
    {
      ticket: ticket(10),
      pullRequest: { ...pullRequest, state: "merged" },
      test: tested("goesLive", { stopped: STOPPED.liveStopped }),
    },
    { ...stage(10), merged: true, why: "It is merged.", ...STOPPED } as HarnessNextStep,
    true,
  ],
  [
    "0 also beside the question its chat asks about it",
    {
      ticket: ticket(10),
      request: { request: "questions", questions: 1, signoff: "go-live" },
      test: tested("goesLive", { stopped: STOPPED.liveStopped }),
    },
    { kind: "request", request: "questions", questions: 1, signoff: "go-live", ...STOPPED },
    true,
  ],
  [
    "0 but in no other chat on the ticket",
    {
      ticket: { ...ticket(10), carried: false },
      test: tested("goesLive", { stopped: STOPPED.liveStopped }),
    },
    { kind: "none", recap: null, reportsTo: null },
    false,
  ],
  [
    "8 a new pull request while Invoyer still says that it is live: no merge that would be refused",
    { ticket: { ...ticket(8), invoyerStage: 12 }, pullRequest },
    stage(8),
    true,
  ],
  [
    "- a ticket Invoyer did not give",
    { ticket: { code: "JKLM-598", carried: true, failed: true } },
    { kind: "unread", ticket: "JKLM-598", failed: true },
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
      unit: { reportsTo: "JKLM-598" },
      wrapUp: wrapUp("Merge it?"),
      ticket: ticket(8),
      pullRequest,
    },
    { kind: "none", recap: "Coding is done.", reportsTo: "JKLM-598" },
    false,
  ],
  [
    "10 a sub-session that asks something still waits on the owner",
    { unit: { reportsTo: "JKLM-598" }, request: questions },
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
