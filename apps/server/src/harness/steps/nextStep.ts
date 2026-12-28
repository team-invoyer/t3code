import type { ThreadPullRequestSnapshot } from "@t3tools/contracts/threadPullRequest";
import type { CcdPlanItem } from "@t3tools/contracts/harnessCcd";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import {
  mergeStage,
  TICKET_STAGE_BLOCKED,
  TICKET_STAGE_VERIFIED_LIVE,
} from "@t3tools/contracts/tickets";

import type { BaseHold } from "../tickets/pullRequestBase.ts";
import type { CutReason } from "../units/CutRuns.ts";

type StepOf<K extends HarnessNextStep["kind"]> = Extract<HarnessNextStep, { readonly kind: K }>;

export interface TicketStanding {
  readonly stage: number;
  readonly stageLabel: string | null;
  readonly blockedReason: string | null;
}

/** What one open chat stands at. Times are epoch milliseconds. */
export interface ChatFacts {
  /** What it asks the owner right now. */
  readonly request: Omit<StepOf<"request">, "kind"> | null;
  /** Its cut-off turn does not go on by itself: what the owner can do about it. */
  readonly stuck: string | null;
  readonly held: CutReason | null;
  readonly running: boolean;
  readonly plan: { readonly items: ReadonlyArray<CcdPlanItem>; readonly at: number } | null;
  /** The sessions it started that still work. */
  readonly units: ReadonlyArray<string>;
  readonly wrapUp: {
    readonly ask: string | null;
    readonly recap: string;
    readonly actions: ReadonlyArray<string>;
    /** It finished the plan; one that says it is blocked leaves the plan open. */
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
  /** Its last turn ended with an error. */
  readonly failed: boolean;
  /** Why it failed for good, when Resolver told the owner. */
  readonly note: string | null;
  /** Set for a sub-session: the ticket or title of its coordinator, while that one is open. */
  readonly unit: { readonly reportsTo: string | null } | null;
}

/** The pinned plan's step, as the chat's task list shows it. */
function planStep({ plan, wrapUp }: ChatFacts): StepOf<"working">["plan"] {
  if (plan === null || (wrapUp !== null && wrapUp.finished && wrapUp.at > plan.at)) return null;
  const active = plan.items.findIndex((item) => item.status === "in_progress");
  const at = active >= 0 ? active : plan.items.findIndex((item) => item.status === "pending");
  return at < 0 ? null : { step: at + 1, of: plan.items.length, name: plan.items[at]!.content };
}

const firstSentence = (text: string) => /^.*?[.!?](?=\s|$)/su.exec(text)?.[0] ?? text;

/** The pull request's own step: merging it, or why it can't be merged yet. */
function mergeStep({
  pullRequest,
  ticket,
}: ChatFacts): StepOf<"merge"> | StepOf<"mergeBlocked"> | null {
  if (pullRequest === null || ticket?.stage === undefined || !mergeStage(ticket.stage)) return null;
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
  const { additions, deletions } = pullRequest;
  return {
    kind: "merge",
    pullRequest: pullRequest.number,
    stage: ticket.stage,
    files: pullRequest.changedFiles ?? null,
    lines: additions === undefined || deletions === undefined ? null : additions + deletions,
  };
}

/** The one rule for what comes next in a chat; the first situation that applies wins. */
export function nextStepOf(facts: ChatFacts): HarnessNextStep {
  const { request, held, units, wrapUp, ownerActedAt, ticket, unit } = facts;
  if (request !== null) return { kind: "request", ...request };
  if (facts.stuck !== null) return { kind: "stuck", reason: facts.stuck };
  if (held !== null) return { kind: "held", reason: held };
  if (facts.running) return { kind: "working", plan: planStep(facts) };
  if (units.length > 0) return { kind: "units", titles: units };
  const resting = {
    kind: "none",
    recap: wrapUp === null ? null : firstSentence(wrapUp.recap),
    reportsTo: unit?.reportsTo ?? null,
  } as const;
  // Its report goes to the coordinator, whose own chat asks the owner.
  if (unit !== null) return resting;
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
  if (ticket === null) return resting;
  if (merge !== null) return merge;
  // Whether an open pull request can be merged depends on the stage too.
  if (ticket.stage === undefined && (ticket.carried || facts.pullRequest?.state === "open")) {
    return { kind: "unread", ticket: ticket.code, failed: ticket.failed };
  }
  if (!ticket.carried || ticket.stage === undefined) return resting;
  if (ticket.stage === TICKET_STAGE_BLOCKED) {
    return { kind: "unblock", reason: ticket.blockedReason ?? null };
  }
  if (ticket.stage === TICKET_STAGE_VERIFIED_LIVE) return { kind: "done" };
  return {
    kind: "stage",
    stage: ticket.stage,
    stageLabel: ticket.stageLabel ?? null,
    failed: facts.failed,
    note: facts.note,
  };
}
