import type { ThreadPullRequestSnapshot } from "@t3tools/contracts/threadPullRequest";
import type { CcdPlanItem } from "@t3tools/contracts/harnessCcd";
import { planAfterWrapUp } from "@t3tools/shared/ccdTurnEvent";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import {
  mergeStage,
  TICKET_STAGE_BLOCKED,
  TICKET_STAGE_SHIPPED,
  TICKET_STAGE_VERIFIED_LIVE,
} from "@t3tools/contracts/tickets";

import type { BaseHold } from "../tickets/pullRequestBase.ts";
import { whyNotLive } from "../tests/notLive.ts";
import type { OwnersWord } from "../tests/testQuestions.ts";
import type { CutReason } from "../units/CutRuns.ts";

type StepOf<K extends HarnessNextStep["kind"]> = Extract<HarnessNextStep, { readonly kind: K }>;

export interface TicketStanding {
  /** As the owner reads it, see `shownStage`. */
  readonly stage: number;
  /** Invoyer's own when that is another one: a merge goes by it. */
  readonly invoyerStage?: number;
  readonly stageLabel: string | null;
  readonly blockedReason: string | null;
}

/** What one open chat stands at. Times are epoch milliseconds. */
export interface ChatFacts {
  /** What it asks the owner right now. */
  readonly request: Omit<StepOf<"request">, "kind"> | null;
  /** Its cut-off turn does not go on by itself: what the owner can do about it. */
  readonly stuck: string | null;
  /** What it asks for the sub-session that has waited longest. */
  readonly carried: StepOf<"request"> | StepOf<"stuck"> | null;
  readonly held: CutReason | null;
  readonly running: boolean;
  /**
   * Its turn ended, but work of its own goes on and wakes it: what that is called, if anything.
   * `checks`: only the watch of its pull request, whose own step says more.
   */
  readonly background: { readonly name: string | null; readonly checks: boolean } | null;
  readonly plan: { readonly items: ReadonlyArray<CcdPlanItem>; readonly at: number } | null;
  /** The sessions it started that still work. */
  readonly units: ReadonlyArray<string>;
  /** None of them is in a turn: each waits for work it left running, maybe a server without an end. */
  readonly unitsRest: boolean;
  readonly wrapUp: {
    readonly ask: string | null;
    readonly recap: string;
    readonly actions: ReadonlyArray<string>;
    /** Not one that says it is blocked. */
    readonly finished: boolean;
    readonly at: number;
  } | null;
  /** When the owner last wrote here, or settled its question elsewhere. */
  readonly ownerActedAt: number | null;
  /**
   * Without a stage until Invoyer gave it; `failed` once it did not. Of several chats on a ticket
   * only the one that carries it takes a step from the stage.
   */
  readonly ticket:
    | ({
        readonly code: string;
        readonly carried: boolean;
        readonly failed: boolean;
      } & Partial<TicketStanding>)
    | null;
  /** Its own; null in all but one of the chats that have the same one. */
  readonly pullRequest:
    | ({ readonly number: number; readonly hold: BaseHold | null } & Pick<
        ThreadPullRequestSnapshot,
        | "state"
        | "isDraft"
        | "mergeability"
        | "checksState"
        | "changedFiles"
        | "additions"
        | "deletions"
      >)
    | null;
  /** The other computer that does the ticket's live step, while that waits or runs. */
  readonly live: NonNullable<StepOf<"none">["waitsFor"]> | null;
  /**
   * The ticket's newest test. With one, the ticket is merged by its question alone.
   */
  readonly test: {
    /** What the owner last said about it. */
    readonly word: OwnersWord | null;
    /** The check of the live version failed, and with what words. */
    readonly liveBad: { readonly note: string | null } | null;
    /** The live version was checked and is good; `at` is null where nobody wrote down when. */
    readonly liveGood?: { readonly note: string | null; readonly at: number | null } | undefined;
    /** Its live step stopped at a command the owner did not allow. */
    readonly stopped?: NonNullable<HarnessNextStep["liveStopped"]> | undefined;
    /** Why their OK put nothing live, and what the chat does about it. */
    readonly notLive: { readonly text: string; readonly next: string } | null;
    /** It is merged, and its commands on the live system did not all run. */
    readonly commandsWait: boolean;
  } | null;
  /** The pull request whose checks the owner's answer waits for. */
  readonly heldChecks: number | null;
  /** Its last turn ended with an error. */
  readonly failed: boolean;
  /** Why it failed for good, when Resolver told the owner. */
  readonly note: string | null;
  /** Set for a sub-session: the ticket or title of its coordinator, while that one is open. */
  readonly unit: { readonly reportsTo: string | null } | null;
}

type Turn = Pick<ChatFacts, "plan" | "wrapUp">;

/** The chat's task list as it stands now. `goesOn`: the work it is about is not over. */
export function planNow({ plan, wrapUp }: Turn, goesOn: boolean) {
  if (plan === null) return null;
  return wrapUp === null || wrapUp.at <= plan.at
    ? { items: plan.items, closed: false }
    : planAfterWrapUp(plan.items, { blocked: !wrapUp.finished, goesOn });
}

/** Whether a turn that runs is still about what the last wrap-up said: nobody asked anew since. */
export const stillAtIt = ({
  wrapUp,
  ownerActedAt,
}: Pick<ChatFacts, "wrapUp" | "ownerActedAt">): boolean =>
  wrapUp === null || ownerActedAt === null || ownerActedAt < wrapUp.at;

/** The open step of the pinned plan, as the chat's task list shows it. */
export function openStep(turn: Turn, goesOn: boolean): StepOf<"working">["plan"] {
  const items = planNow(turn, goesOn)?.items ?? [];
  const active = items.findIndex((item) => item.status === "in_progress");
  const at = active >= 0 ? active : items.findIndex((item) => item.status === "pending");
  if (at < 0) return null;
  const next = items.find((item, index) => index > at && item.status === "pending");
  return {
    step: at + 1,
    of: items.length,
    name: items[at]!.content,
    ...(next === undefined ? {} : { next: next.content }),
  };
}

const firstSentence = (text: string) => /^.*?[.!?](?=\s|$)/su.exec(text)?.[0] ?? text;

const canMergeAt = (ticket: ChatFacts["ticket"]) => {
  const stage = ticket?.invoyerStage ?? ticket?.stage;
  return stage !== undefined && mergeStage(stage);
};

/** The pull request's own step: merging it, or why it can't be merged yet. */
function mergeStep({
  pullRequest,
  test,
  ticket,
}: ChatFacts): StepOf<"merge"> | StepOf<"mergeBlocked"> | null {
  if (pullRequest === null || ticket?.stage === undefined || !canMergeAt(ticket)) return null;
  if (pullRequest.state !== "open" || pullRequest.isDraft) return null;
  const { hold } = pullRequest;
  if (hold !== null) return { kind: "mergeBlocked", pullRequest: pullRequest.number, ...hold };
  const reason =
    pullRequest.mergeability === "conflicting"
      ? "conflicts"
      : pullRequest.checksState === "failing"
        ? "checks"
        : null;
  if (reason !== null) {
    return { kind: "mergeBlocked", pullRequest: pullRequest.number, reason, on: null };
  }
  if (test !== null || pullRequest.checksState === "pending") return null;
  const { additions, deletions } = pullRequest;
  return {
    kind: "merge",
    pullRequest: pullRequest.number,
    stage: ticket.stage,
    files: pullRequest.changedFiles ?? null,
    lines: additions === undefined || deletions === undefined ? null : additions + deletions,
  };
}

/** Whether its open pull request could be merged but for checks that still run. */
const runsChecks = ({ pullRequest, ticket }: ChatFacts) =>
  pullRequest?.state === "open" &&
  !pullRequest.isDraft &&
  pullRequest.checksState === "pending" &&
  canMergeAt(ticket);

const NOT_SHIPPED = "It is merged.";

/** What the test adds to a step that is taken from the ticket's stage. */
function standingOf(
  { failed, pullRequest, test, ticket }: ChatFacts,
  notLive: NonNullable<ChatFacts["test"]>["notLive"],
): Pick<StepOf<"stage">, "merged" | "test" | "why"> {
  if (test === null) return {};
  if (test.liveBad !== null) {
    const { note } = test.liveBad;
    return { test: "liveBad", ...(note === null ? {} : { why: note }) };
  }
  if (test.word === "notRight") return { test: "notRight" };
  const isAccepted = test.word === "goesLive" || test.word === "works";
  if (isAccepted && pullRequest?.state === "merged" && mergeStage(ticket?.stage ?? 0)) {
    // Why it failed says more.
    return { merged: true, ...(failed ? {} : { why: NOT_SHIPPED }) };
  }
  // It stopped, so nothing says that it goes on with it.
  return notLive === null ? {} : { why: notLive.text };
}

/**
 * The live version was checked, so the chat has nothing left to do and would only say so again. The
 * owner may still have to see what only they can, behind their sign-in.
 */
function lookOf({ test, ticket, wrapUp }: ChatFacts): StepOf<"stage">["look"] {
  const good = test?.liveGood;
  if (good === undefined || ticket?.stage !== TICKET_STAGE_SHIPPED) return undefined;
  const isSaidSince = wrapUp !== null && wrapUp.at >= (good.at ?? 0);
  return { what: isSaidSince ? wrapUp.recap : good.note };
}

/**
 * What stands beside every step of the chat that carries the ticket: its live version is broken,
 * until it is verified, or its live step stopped on the way.
 */
const besides = ({
  test,
  ticket,
  unit,
}: ChatFacts): Pick<HarnessNextStep, "liveBroken" | "liveStopped"> => {
  if (test === null || unit !== null || ticket?.carried !== true) return {};
  if (test.stopped !== undefined) return { liveStopped: test.stopped };
  return test.liveBad === null || ticket.stage === TICKET_STAGE_VERIFIED_LIVE
    ? {}
    : { liveBroken: { why: test.liveBad.note } };
};

export const nextStepOf = (facts: ChatFacts): HarnessNextStep => ({
  ...decide(facts),
  ...besides(facts),
});

/** The one rule for what comes next in a chat; the first situation that applies wins. */
function decide(facts: ChatFacts): HarnessNextStep {
  const { request, held, units, wrapUp, ownerActedAt, ticket, unit } = facts;
  if (request !== null) return { kind: "request", ...request };
  if (facts.stuck !== null) return { kind: "stuck", reason: facts.stuck };
  if (facts.carried !== null) return facts.carried;
  const resting = {
    kind: "none",
    recap: wrapUp === null ? null : firstSentence(wrapUp.recap),
    reportsTo: unit?.reportsTo ?? null,
  } as const;
  if (facts.heldChecks !== null) return { ...resting, waitsForChecks: facts.heldChecks };
  if (held !== null) return { kind: "held", reason: held };
  // Somebody merged it on its host after all.
  const notLive = facts.pullRequest?.state === "merged" ? null : (facts.test?.notLive ?? null);
  if (facts.running) {
    const plan = openStep(facts, stillAtIt(facts));
    return { kind: "working", plan, ...(notLive === null ? {} : { why: whyNotLive(notLive) }) };
  }
  const { background } = facts;
  const plan = openStep(facts, true);
  const waits: HarnessNextStep | null =
    units.length > 0
      ? { kind: "units", titles: units, ...(plan === null ? {} : { plan }) }
      : background === null
        ? null
        : { kind: "working", plan, background: background.name };
  if (units.length > 0 && !facts.unitsRest) return waits!;
  const wakes = ticket?.stage === TICKET_STAGE_BLOCKED ? null : waits;
  // Its report goes to the coordinator, whose own chat asks the owner.
  if (unit !== null) return wakes ?? resting;
  const merge = mergeStep(facts);
  const ask = wrapUp?.ask?.trim();
  if (wrapUp !== null && ask && (ownerActedAt === null || ownerActedAt < wrapUp.at)) {
    return {
      kind: "ask",
      ask,
      recap: wrapUp.recap,
      actions: wrapUp.actions,
      canMerge: merge?.kind === "merge",
    };
  }
  if (wakes !== null && (units.length > 0 || background?.checks === false)) return wakes;
  if (ticket === null) return wakes ?? resting;
  const isStuck = facts.failed || ticket.stage === TICKET_STAGE_BLOCKED;
  // The owner says when: it is not among what waits on them.
  const commandsWait = facts.test?.commandsWait === true;
  if ((facts.test?.word === "parked" || commandsWait) && !isStuck) {
    if (!ticket.carried) return resting;
    return { ...resting, ...(commandsWait ? { commandsWait: true } : { parked: true }) };
  }
  // That computer merges it too, and its result comes into the ticket's chat.
  if (facts.live !== null && !isStuck && merge?.kind !== "mergeBlocked") {
    return ticket.carried ? { ...resting, waitsFor: facts.live } : resting;
  }
  // What its host says of the pull request is the chat's to repair then, and it knows.
  if (merge !== null && notLive === null) return merge;
  if (facts.test === null && runsChecks(facts)) {
    return { ...resting, waitsForChecks: facts.pullRequest!.number };
  }
  if (wakes !== null) return wakes;
  // Whether an open pull request can be merged depends on the stage too.
  if (ticket.stage === undefined && (ticket.carried || facts.pullRequest?.state === "open")) {
    return { kind: "unread", ticket: ticket.code, failed: ticket.failed };
  }
  if (!ticket.carried || ticket.stage === undefined) return resting;
  if (ticket.stage === TICKET_STAGE_BLOCKED) {
    return { kind: "unblock", reason: ticket.blockedReason ?? null };
  }
  if (ticket.stage === TICKET_STAGE_VERIFIED_LIVE) return { kind: "done" };
  const standing = standingOf(facts, notLive);
  const isLeft = facts.failed || standing.test !== undefined || standing.why !== undefined;
  const look = isLeft ? undefined : lookOf(facts);
  return {
    kind: "stage",
    stage: ticket.stage,
    stageLabel: ticket.stageLabel ?? null,
    failed: facts.failed,
    note: facts.note,
    ...standing,
    ...(look === undefined ? {} : { look }),
  };
}
