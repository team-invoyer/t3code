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

/** The tokens the test and push gates ask the owner to click. */
export const HarnessSignoff = Schema.Literals(["smoke-pass", "prod-smoke-pass", "push-confirm"]);
export type HarnessSignoff = typeof HarnessSignoff.Type;

/**
 * What comes next in a chat, decided once on the server; clients only word it. `ask`, `recap`,
 * `actions`, `name`, `reason`, `note` and `titles` can be an agent's words: clients render them as
 * plain text.
 */
export const HarnessNextStep = Schema.Union([
  /** The chat asks the owner something and has its own card for it. */
  Schema.Struct({
    kind: Schema.Literal("request"),
    request: Schema.Literals(["questions", "command", "secret", "settings", "action", "guest"]),
    questions: Schema.Number,
    signoff: Schema.NullOr(HarnessSignoff),
  }),
  /** Its turn was cut off and can't go on by itself; `reason` says what the owner can do. */
  Schema.Struct({ kind: Schema.Literal("stuck"), reason: Schema.String }),
  /** An outage or a usage limit cut its turn off; it goes on by itself. */
  Schema.Struct({
    kind: Schema.Literal("held"),
    reason: Schema.Literals(["limit", "unreachable"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("working"),
    /** The pinned plan's current step, counted from 1. */
    plan: Schema.NullOr(
      Schema.Struct({ step: Schema.Number, of: Schema.Number, name: Schema.String }),
    ),
  }),
  /** Idle until the sessions it started are done. */
  Schema.Struct({ kind: Schema.Literal("units"), titles: Schema.Array(Schema.String) }),
  /** Its last wrap-up asks something the owner has not answered. */
  Schema.Struct({
    kind: Schema.Literal("ask"),
    ask: Schema.String,
    recap: Schema.String,
    actions: Schema.Array(Schema.String),
    /** Its pull request could be merged as well: the shipping bar keeps the Merge button. */
    canMerge: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("merge"),
    pullRequest: Schema.Number,
    stage: Schema.Number,
    files: Schema.NullOr(Schema.Number),
    lines: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({
    kind: Schema.Literal("mergeBlocked"),
    pullRequest: Schema.Number,
    /** `mergedBase`: it goes into a branch that was merged already. */
    reason: Schema.Literals(["conflicts", "checks", "buildsOn", "mergedBase"]),
    /** For `buildsOn` the pull request whose branch it goes into, which is merged first. */
    on: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({ kind: Schema.Literal("unblock"), reason: Schema.NullOr(Schema.String) }),
  /** The chat did not say: taken from the ticket's stage. */
  Schema.Struct({
    kind: Schema.Literal("stage"),
    stage: Schema.Number,
    stageLabel: Schema.NullOr(Schema.String),
    /** Its last turn ended with an error. */
    failed: Schema.Boolean,
    /** Why it failed for good, when Resolver told the owner. */
    note: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("done") }),
  /** The ticket is not read yet, or with `failed` Invoyer did not give it. */
  Schema.Struct({
    kind: Schema.Literal("unread"),
    ticket: Schema.String,
    failed: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("none"),
    recap: Schema.NullOr(Schema.String),
    /** The ticket or title of the coordinator a sub-session reports to. */
    reportsTo: Schema.NullOr(Schema.String),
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
