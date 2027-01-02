/**
 * The live step of a tested ticket on the computer the owner named for live work. That computer's
 * app is connected to both servers and carries everything between them: the ticket's server decides
 * from its own questions what waits and hands it out once, the other one runs it in a chat that
 * never asks. What it needs from the owner is asked in the ticket's chat.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope } from "./auth.ts";
import { EnvironmentId, ThreadId } from "./baseSchemas.ts";
import {
  HarnessTestInput,
  HarnessTestLiveNeed,
  HarnessTestLiveResult,
  HarnessTestRun,
} from "./harnessTests.ts";

export const HARNESS_LIVE_WS_METHODS = {
  /** On the ticket's server. */
  waiting: "harnessTests.liveWaiting",
  claim: "harnessTests.claimLive",
  report: "harnessTests.reportLive",
  /** On the live computer's own server. */
  start: "harnessTests.startLive",
  runs: "harnessTests.liveRuns",
  told: "harnessTests.liveTold",
} as const;

/** All of them are the owner's: one merges, one opens commands on a live server. */
export const HARNESS_LIVE_RPC_SCOPES = {
  [HARNESS_LIVE_WS_METHODS.waiting]: AuthAccessWriteScope,
  [HARNESS_LIVE_WS_METHODS.claim]: AuthAccessWriteScope,
  [HARNESS_LIVE_WS_METHODS.report]: AuthAccessWriteScope,
  [HARNESS_LIVE_WS_METHODS.start]: AuthAccessWriteScope,
  [HARNESS_LIVE_WS_METHODS.runs]: AuthAccessWriteScope,
  [HARNESS_LIVE_WS_METHODS.told]: AuthAccessWriteScope,
} as const;

/** How often the live computer's app calls `waiting`; three missed calls and it counts as off. */
export const HARNESS_LIVE_SIGN_SECONDS = 20;

/** One claim of one live step. A second claim of the same step has another one. */
export const HarnessLiveClaim = Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/u));

export const HarnessLiveJob = Schema.Struct({
  ...HarnessTestInput.fields,
  claim: HarnessLiveClaim,
  title: Schema.String,
  /** The ticket's chat, which hears how it went. */
  chat: Schema.Struct({ threadId: ThreadId, title: Schema.String }),
  repo: Schema.NullOr(Schema.String),
  /** The tested commit, and what its merge made of it when there was one. */
  commit: Schema.String,
  merged: Schema.NullOr(Schema.String),
  goesLive: Schema.NullOr(Schema.String),
  /** Word for word what the owner read and allowed. Each line runs once; no other one is allowed. */
  steps: Schema.Array(Schema.String),
  checks: Schema.Array(Schema.String),
  needs: Schema.Array(HarnessTestLiveNeed),
});
export type HarnessLiveJob = typeof HarnessLiveJob.Type;

export const HarnessLiveReport = Schema.Union([
  /** Said before anything runs: from here on the step is never handed out again. */
  Schema.Struct({ state: Schema.Literal("started") }),
  /** A sign of life while its chat works. */
  Schema.Struct({ state: Schema.Literal("working") }),
  /** Nothing ran: no folder for the project there, or its settings wait for the owner. */
  Schema.Struct({ state: Schema.Literal("notStarted"), note: Schema.String }),
  /** Its chat came to a command nobody allowed. The ticket's chat asks about it. */
  Schema.Struct({
    state: Schema.Literal("stopped"),
    command: Schema.String,
    note: Schema.NullOr(Schema.String),
    /** The allowed commands that ran before it, in their order. Absent: an older app. */
    ran: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    state: Schema.Literal("done"),
    result: HarnessTestLiveResult,
    note: Schema.NullOr(Schema.String),
    /** What still waits, with `owed` only. */
    owed: Schema.Array(Schema.String),
    /** The test's record on the live computer that holds the pictures of the check. */
    pictures: Schema.optionalKey(HarnessTestRun),
  }),
]);
export type HarnessLiveReport = typeof HarnessLiveReport.Type;

/** A live step on this computer. It stays until the ticket's server has heard its last report. */
export const HarnessLiveRun = Schema.Struct({
  ...HarnessTestInput.fields,
  claim: HarnessLiveClaim,
  /** The ticket's computer. */
  from: EnvironmentId,
  /** Null when it could not start. */
  threadId: Schema.NullOr(ThreadId),
  report: HarnessLiveReport,
});
export type HarnessLiveRun = typeof HarnessLiveRun.Type;

export const HarnessLiveErrorReason = Schema.Literals([
  "owner-confirmation-required",
  "not-found",
  /** Nothing waits for this computer: it is not the one for live work, or the step is done. */
  "nothing-waits",
  /** Somebody has it already. */
  "taken",
  /** The owner's OK is older than seven days; the ticket's chat asks again. */
  "expired",
  /** It can't go live as tested; the ticket's chat was told why. */
  "refused",
  "unexpected",
]);
export type HarnessLiveErrorReason = typeof HarnessLiveErrorReason.Type;

export class HarnessLiveError extends Schema.TaggedError<HarnessLiveError>()("HarnessLiveError", {
  reason: HarnessLiveErrorReason,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** The computer that calls, as the ticket's server knows it from its setting. */
const Computer = { computer: EnvironmentId };

export const HarnessLiveRpcs = RpcGroup.make(
  /** Says that the computer is on, and hears which steps wait for it. */
  Rpc.make(HARNESS_LIVE_WS_METHODS.waiting, {
    payload: Schema.Struct(Computer),
    success: Schema.Array(HarnessTestInput),
    error: HarnessLiveError,
  }),
  /** Takes one: merges first when the owner's answer waited for this computer. */
  Rpc.make(HARNESS_LIVE_WS_METHODS.claim, {
    payload: Schema.Struct({ ...HarnessTestInput.fields, ...Computer }),
    success: HarnessLiveJob,
    error: HarnessLiveError,
  }),
  Rpc.make(HARNESS_LIVE_WS_METHODS.report, {
    payload: Schema.Struct({
      ...HarnessTestInput.fields,
      claim: HarnessLiveClaim,
      report: HarnessLiveReport,
    }),
    success: Schema.Struct({}),
    error: HarnessLiveError,
  }),
  /** Starts the chat that does it. Asked again for the same claim, it starts no second one. */
  Rpc.make(HARNESS_LIVE_WS_METHODS.start, {
    payload: Schema.Struct({ from: EnvironmentId, job: HarnessLiveJob }),
    success: HarnessLiveRun,
    error: HarnessLiveError,
  }),
  /** Every live step on this computer that the ticket's server has not heard the end of. */
  Rpc.make(HARNESS_LIVE_WS_METHODS.runs, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessLiveRun),
    error: HarnessLiveError,
    stream: true,
  }),
  /** The ticket's server has the last report: the step is over here too. */
  Rpc.make(HARNESS_LIVE_WS_METHODS.told, {
    payload: Schema.Struct({ claim: HarnessLiveClaim }),
    success: Schema.Struct({}),
    error: HarnessLiveError,
  }),
);
