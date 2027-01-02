/**
 * Harness "Sessions" (screen 04): which account each thread runs on, each account's meter, and
 * the next step of every open chat. Thread state itself comes from the regular thread shells.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthOrchestrationReadScope } from "./auth.ts";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThreadLineage,
  type OrchestrationV2CreationSource,
} from "./orchestrationV2.ts";

export const HARNESS_SESSIONS_WS_METHODS = {
  accounts: "harnessSessions.accounts",
  readyToArchive: "harnessSessions.readyToArchive",
  nextSteps: "harnessSessions.nextSteps",
} as const;

export const HARNESS_SESSIONS_RPC_SCOPES = {
  [HARNESS_SESSIONS_WS_METHODS.accounts]: AuthOrchestrationReadScope,
  [HARNESS_SESSIONS_WS_METHODS.readyToArchive]: AuthOrchestrationReadScope,
  [HARNESS_SESSIONS_WS_METHODS.nextSteps]: AuthOrchestrationReadScope,
} as const;

export const HarnessSessionAccount = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** A ticket prefix such as "BRC": the account takes only that client's work. */
  reservedFor: Schema.NullOr(Schema.String),
  /** Five-hour window use, 0–1; null before the first reading. */
  fill: Schema.NullOr(Schema.Number),
  status: Schema.Literals(["usable", "low", "dry", "needsSignIn"]),
});
export type HarnessSessionAccount = typeof HarnessSessionAccount.Type;

export const HarnessSessionPlacement = Schema.Struct({
  threadId: Schema.String,
  accountId: Schema.String,
  pinned: Schema.Boolean,
});
export type HarnessSessionPlacement = typeof HarnessSessionPlacement.Type;

export const HarnessSessionAccounts = Schema.Struct({
  accounts: Schema.Array(HarnessSessionAccount),
  /** Threads not listed run on the main (signed-in) account. */
  placements: Schema.Array(HarnessSessionPlacement),
});
export type HarnessSessionAccounts = typeof HarnessSessionAccounts.Type;

/** A ticket's unit threads that are merged, idle and have no open question. */
export const HarnessReadyToArchive = Schema.Struct({
  ticket: Schema.String,
  units: Schema.Array(Schema.String),
  threadIds: Schema.Array(Schema.String),
});
export type HarnessReadyToArchive = typeof HarnessReadyToArchive.Type;

/** Delegated by `delegate_task`: Claude's own subagents, side chats and workflow steps are not. */
export const isSubSession = (thread: {
  readonly lineage: OrchestrationV2AppThreadLineage;
  readonly creationSource: OrchestrationV2CreationSource;
}): boolean =>
  thread.lineage.relationshipToParent === "subagent" &&
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true &&
  !isProviderNativeSubagentThread(thread);

/** How the id of a live step's chat begins, so every rule about it holds from its first moment. */
export const LIVE_STEP_THREAD = "thread:harness-live:";

/**
 * The chat of a live step, which a ticket's chat on another computer waits for, or one that goes
 * back to it: a fork keeps its root. It runs under the ticket's code and is never the ticket's own.
 */
export const isLiveStepChat = (thread: {
  readonly lineage: { readonly rootThreadId: string };
}): boolean => thread.lineage.rootThreadId.startsWith(LIVE_STEP_THREAD);

/** The tokens the test and push gates ask the owner to click; the last two ask about a test. */
export const HarnessSignoff = Schema.Literals([
  "smoke-pass",
  "prod-smoke-pass",
  "push-confirm",
  "test-ok",
  "go-live",
]);
export type HarnessSignoff = typeof HarnessSignoff.Type;

/** A sub-session whose ticket's chat asks the owner for it. */
export const HarnessSubSession = Schema.Struct({ threadId: Schema.String, title: Schema.String });
export type HarnessSubSession = typeof HarnessSubSession.Type;

/** An approval card of a sub-session: its ticket's chat shows it, and the answer goes to `threadId`. */
export const HarnessSubSessionApproval = Schema.Struct({
  /** The thread that asks: the sub-session, or a subagent of Claude's own below it. */
  threadId: Schema.String,
  /** Its newest open request. The thread's own requests say whether there are more. */
  requestId: Schema.String,
  session: HarnessSubSession,
  since: Schema.String,
});
export type HarnessSubSessionApproval = typeof HarnessSubSessionApproval.Type;

const Broken = {
  /**
   * The check of the ticket's live version failed, and nothing says that it is right since: the
   * owner sees that first, whatever the chat does or asks. `why`: in the report's words.
   */
  liveBroken: Schema.optionalKey(Schema.Struct({ why: Schema.NullOr(Schema.String) })),
  /**
   * The live step came to a command the owner did not allow and stopped there: it is merged, and
   * part of it may have run. Until they answer the next question about it, or leave it.
   */
  liveStopped: Schema.optionalKey(
    Schema.Struct({
      computer: Schema.String,
      command: Schema.String,
      /** When it stopped; the chat's `since` is about what it does meanwhile. */
      at: Schema.optionalKey(Schema.String),
    }),
  ),
};

/** The pinned plan's current step, counted from 1, and the one after it, if any is left. */
const PlanStep = Schema.Struct({
  step: Schema.Number,
  of: Schema.Number,
  name: Schema.String,
  next: Schema.optionalKey(Schema.String),
});

/**
 * What comes next in a chat, decided once on the server; clients only word it. `ask`, `recap`,
 * `actions`, `name`, `next`, `background`, `reason`, `note` and `titles` can be an agent's words:
 * clients render them as plain text.
 */
export const HarnessNextStep = Schema.Union([
  /** The chat asks the owner something and has its own card for it. */
  Schema.Struct({
    kind: Schema.Literal("request"),
    ...Broken,
    request: Schema.Literals(["questions", "command", "secret", "settings", "action", "guest"]),
    questions: Schema.Number,
    signoff: Schema.NullOr(HarnessSignoff),
    /** How long the owner's check takes, for `test-ok` when its test says so. */
    minutes: Schema.optionalKey(Schema.Int),
    /** A sub-session asks, not the chat itself. `questions` then counts the threads that ask. */
    from: Schema.optionalKey(HarnessSubSession),
    /** How many other sub-sessions need the owner too. Absent: none. */
    others: Schema.optionalKey(Schema.Int),
  }),
  /** Its turn was cut off and can't go on by itself; `reason` says what the owner can do. */
  Schema.Struct({
    kind: Schema.Literal("stuck"),
    ...Broken,
    reason: Schema.String,
    /** It is this sub-session's turn, not the chat's own. */
    from: Schema.optionalKey(HarnessSubSession),
  }),
  /** An outage or a usage limit cut its turn off; it goes on by itself. */
  Schema.Struct({
    kind: Schema.Literal("held"),
    ...Broken,
    reason: Schema.Literals(["limit", "unreachable"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("working"),
    ...Broken,
    plan: Schema.NullOr(PlanStep),
    /** Why it works although the owner said OK: nothing was put live, and what it does about it. */
    why: Schema.optionalKey(Schema.String),
    /**
     * Its turn ended, and work it left running wakes it: that work's name, if it has one. Absent:
     * a turn runs.
     */
    background: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  /** Idle until the sessions it started are done. */
  Schema.Struct({
    kind: Schema.Literal("units"),
    ...Broken,
    titles: Schema.Array(Schema.String),
    /** Of the chat's own plan. Absent: it has none that is open. */
    plan: Schema.optionalKey(PlanStep),
  }),
  /** Its last wrap-up asks something the owner has not answered. */
  Schema.Struct({
    kind: Schema.Literal("ask"),
    ...Broken,
    ask: Schema.String,
    recap: Schema.String,
    actions: Schema.Array(Schema.String),
    /** Its pull request could be merged as well: the shipping bar keeps the Merge button. */
    canMerge: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("merge"),
    ...Broken,
    pullRequest: Schema.Number,
    stage: Schema.Number,
    files: Schema.NullOr(Schema.Number),
    lines: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({
    kind: Schema.Literal("mergeBlocked"),
    ...Broken,
    pullRequest: Schema.Number,
    /** `mergedBase`: it goes into a branch that was merged already. */
    reason: Schema.Literals(["conflicts", "checks", "buildsOn", "mergedBase"]),
    /** For `buildsOn` the pull request whose branch it goes into, which is merged first. */
    on: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({
    kind: Schema.Literal("unblock"),
    ...Broken,
    reason: Schema.NullOr(Schema.String),
  }),
  /** The chat did not say: taken from the ticket's stage. */
  Schema.Struct({
    kind: Schema.Literal("stage"),
    ...Broken,
    stage: Schema.Number,
    stageLabel: Schema.NullOr(Schema.String),
    /** Its last turn ended with an error. */
    failed: Schema.Boolean,
    /** Why it failed for good, when Resolver told the owner. */
    note: Schema.NullOr(Schema.String),
    /** The owner said that the test is not right, or the check of the live version failed. */
    test: Schema.optionalKey(Schema.Literals(["notRight", "liveBad"])),
    /** Merged with the owner's OK, whatever the stage says: its chat stopped before it was live. */
    merged: Schema.optionalKey(Schema.Literal(true)),
    /**
     * With `liveBad` what failed, in the report's words. With `merged`: what is left. Else why the
     * owner's OK put nothing live. The chat stopped before it did anything about that.
     */
    why: Schema.optionalKey(Schema.String),
    /**
     * The live version was checked and is good, and the owner's own look is all that is left: they
     * say that it is right, or what is wrong. `what`: in the chat's or the check's words. An older
     * client offers Continue.
     */
    look: Schema.optionalKey(Schema.Struct({ what: Schema.NullOr(Schema.String) })),
  }),
  Schema.Struct({ kind: Schema.Literal("done"), ...Broken }),
  /** The ticket is not read yet, or with `failed` Invoyer did not give it. */
  Schema.Struct({
    kind: Schema.Literal("unread"),
    ...Broken,
    ticket: Schema.String,
    failed: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("none"),
    ...Broken,
    recap: Schema.NullOr(Schema.String),
    /** The ticket or title of the coordinator a sub-session reports to. */
    reportsTo: Schema.NullOr(Schema.String),
    /**
     * Another computer is at the ticket's live step, or takes it by itself once it is on. How it
     * went comes into this chat. `on`: it gives signs of life; absent from an older server, and
     * from one that started moments ago.
     */
    waitsFor: Schema.optionalKey(
      Schema.Struct({
        computer: Schema.String,
        running: Schema.Boolean,
        on: Schema.optionalKey(Schema.Boolean),
        /** It is merged, and commands of the owner's OK have not all run. */
        commands: Schema.optionalKey(Schema.Literal(true)),
      }),
    ),
    /** The pull request whose checks run: it is merged, or can be, once they are green. */
    waitsForChecks: Schema.optionalKey(Schema.Int),
    /** The owner said that it works but does not go live yet: "Put it live" has the chat ask again. */
    parked: Schema.optionalKey(Schema.Literal(true)),
    /** It is merged, and its commands on the live system did not all run. */
    commandsWait: Schema.optionalKey(Schema.Literal(true)),
  }),
]);
export type HarnessNextStep = typeof HarnessNextStep.Type;

export const HarnessChatStep = Schema.Struct({
  threadId: Schema.String,
  /** ISO time the chat has stood at this step. */
  since: Schema.String,
  /** The owner put it aside until then; anything new in the chat brings it back. */
  asideUntil: Schema.NullOr(Schema.String),
  step: HarnessNextStep,
  /** The approval cards of its sub-sessions, the longest wait first. Absent: there are none. */
  approvals: Schema.optionalKey(Schema.Array(HarnessSubSessionApproval)),
  /**
   * For a sub-session its ticket's chat, where the owner answers for it and where everything that
   * is about it leads. Absent: this chat asks the owner itself.
   */
  asksIn: Schema.optionalKey(Schema.String),
  /** What a sub-session asks in `asksIn`, for a list that names every one that asks. */
  asks: Schema.optionalKey(
    Schema.Struct({
      step: HarnessNextStep,
      /** Its first line in the agent's words: plain text. Null where the step says it all. */
      text: Schema.NullOr(Schema.String),
    }),
  ),
  /** The finished steps of its task list. Absent: it keeps none, or is done and left some open. */
  tasks: Schema.optionalKey(Schema.Struct({ done: Schema.Int, of: Schema.Int })),
  /**
   * The stage of the ticket, on the one chat that carries it; of its newest pull request or test,
   * when it was live before. Absent: not read yet.
   */
  stage: Schema.optionalKey(Schema.Int),
});
export type HarnessChatStep = typeof HarnessChatStep.Type;

const OWNERS_KINDS: ReadonlySet<HarnessNextStep["kind"]> = new Set([
  "request",
  "stuck",
  "ask",
  "merge",
  "mergeBlocked",
  "unblock",
  "stage",
]);

/** Whether the step is the owner's; otherwise there is nothing for them to do in the chat. */
export const isOwnersStep = (step: HarnessNextStep): boolean => OWNERS_KINDS.has(step.kind);

/** The chat works, or waits for work that brings it on, such as another computer's live step. */
export const goesOnAlone = (step: HarnessNextStep | undefined): boolean =>
  step?.kind === "working" ||
  step?.kind === "units" ||
  step?.kind === "held" ||
  (step?.kind === "none" && step.waitsFor !== undefined);

/** Whether the chat stands still until the owner acts, and is not put aside. */
export const waitsOnOwner = (chat: HarnessChatStep): boolean =>
  chat.asideUntil === null && isOwnersStep(chat.step);

/** `reset` starts over with every open chat; otherwise only what changed. */
export const HarnessNextSteps = Schema.Struct({
  reset: Schema.Boolean,
  steps: Schema.Array(HarnessChatStep),
  gone: Schema.Array(Schema.String),
});
export type HarnessNextSteps = typeof HarnessNextSteps.Type;

export class HarnessSessionsError extends Schema.TaggedError<HarnessSessionsError>()(
  "HarnessSessionsError",
  { detail: Schema.String },
) {
  override get message(): string {
    return `Sessions failed: ${this.detail}`;
  }
}

export const HarnessSessionsRpcs = RpcGroup.make(
  Rpc.make(HARNESS_SESSIONS_WS_METHODS.accounts, {
    payload: Schema.Struct({}),
    success: HarnessSessionAccounts,
    error: HarnessSessionsError,
  }),
  Rpc.make(HARNESS_SESSIONS_WS_METHODS.readyToArchive, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessReadyToArchive),
    error: HarnessSessionsError,
  }),
  Rpc.make(HARNESS_SESSIONS_WS_METHODS.nextSteps, {
    payload: Schema.Struct({}),
    success: HarnessNextSteps,
    stream: true,
  }),
);
