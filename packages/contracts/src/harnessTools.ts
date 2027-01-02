/**
 * Harness screens G1 New session, T1 Night queue, T2 Units board, T3 Client drafts and
 * T5 Scheduled, T4 Run & preview. Reads need `orchestration:read`; every write is the owner's click and needs
 * `access:write`, which agent MCP sessions never hold.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";
import { TicketProject, TicketWriteResult } from "./tickets.ts";
import { HarnessUnitRow } from "./harnessUnits.ts";

const TASK_CODE = /^[A-Z]+-\d+(?:-\d+)?$/;

/** Trimmed and upper-cased, or null when it is not an Invoyer task code such as ABC-042-8. */
export function harnessTaskCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return TASK_CODE.test(code) ? code : null;
}

/** 1–4 Brainstorm, 5–6 Coding, 7–12 Testing & shipping, 13 Blocked. */
export function harnessPartOfStage(stage: number): 1 | 2 | 3 | "blocked" {
  if (stage === 13) return "blocked";
  if (stage >= 7) return 3;
  if (stage >= 5) return 2;
  return 1;
}

/**
 * The Part a ticket runs in, as CLAUDE.md routes it: 1–4 Brainstorm; 5–8 without a recorded
 * coding-start confirmation back to Brainstorm; 5–6 Coding; 7–12 confirmed, or 9–12 any, Testing
 * & shipping; 13 Blocked.
 */
export function ticketPart(stage: number, codingStartConfirmed: boolean): 1 | 2 | 3 | "blocked" {
  if (stage === 13) return "blocked";
  if (stage >= 9) return 3;
  if (stage >= 5 && !codingStartConfirmed) return 1;
  if (stage >= 7) return 3;
  if (stage >= 5) return 2;
  return 1;
}

export const HARNESS_TOOLS_WS_METHODS = {
  sessionPreview: "harnessSessions.preview",
  queueRows: "harnessNightQueue.rows",
  queueStart: "harnessNightQueue.start",
  queueRuns: "harnessNightQueue.runs",
  unitsBoard: "harnessUnits.board",
  scheduledList: "harnessScheduled.list",
  scheduledView: "harnessScheduled.view",
  scheduledApprove: "harnessScheduled.approve",
  scheduledRevoke: "harnessScheduled.revoke",
  draftsList: "harnessDrafts.list",
  draftsApprove: "harnessDrafts.approve",
  draftsDiscard: "harnessDrafts.discard",
  runList: "harnessRuns.list",
  runStart: "harnessRuns.start",
  runStop: "harnessRuns.stop",
  runLog: "harnessRuns.log",
  sessionContinue: "harnessSessions.continue",
  ticketCoordinators: "harnessSessions.coordinators",
} as const;

const M = HARNESS_TOOLS_WS_METHODS;
export const HARNESS_TOOLS_RPC_SCOPES = {
  [M.sessionPreview]: AuthOrchestrationReadScope,
  [M.queueRows]: AuthOrchestrationReadScope,
  [M.queueStart]: AuthAccessWriteScope,
  [M.queueRuns]: AuthOrchestrationReadScope,
  [M.unitsBoard]: AuthOrchestrationReadScope,
  [M.scheduledList]: AuthOrchestrationReadScope,
  [M.scheduledView]: AuthOrchestrationReadScope,
  [M.scheduledApprove]: AuthAccessWriteScope,
  [M.scheduledRevoke]: AuthAccessWriteScope,
  [M.draftsList]: AuthOrchestrationReadScope,
  [M.draftsApprove]: AuthAccessWriteScope,
  [M.draftsDiscard]: AuthAccessWriteScope,
  [M.runList]: AuthOrchestrationReadScope,
  [M.runStart]: AuthAccessWriteScope,
  [M.runStop]: AuthAccessWriteScope,
  [M.runLog]: AuthOrchestrationReadScope,
  [M.sessionContinue]: AuthAccessWriteScope,
  [M.ticketCoordinators]: AuthOrchestrationReadScope,
} as const;

export const HarnessRunCommand = Schema.Struct({
  id: Schema.String,
  project: Schema.String,
  name: Schema.String,
  command: Schema.String,
  address: Schema.NullOr(Schema.String),
  /** Runs under the shared heavy-test lock. */
  heavy: Schema.Boolean,
  status: Schema.Literals(["running", "failed", "stopped"]),
  /** ISO time it started; null when it never ran here. */
  startedAt: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
});
export type HarnessRunCommand = typeof HarnessRunCommand.Type;

export const HarnessRunEnvironment = Schema.Struct({
  lockFile: Schema.String,
  lockHeld: Schema.Boolean,
  /** Caught messages; null when Mailpit did not answer. */
  mailCount: Schema.NullOr(Schema.Number),
  mailUrl: Schema.String,
});
export type HarnessRunEnvironment = typeof HarnessRunEnvironment.Type;

export const HarnessRunList = Schema.Struct({
  commands: Schema.Array(HarnessRunCommand),
  environment: HarnessRunEnvironment,
});
export type HarnessRunList = typeof HarnessRunList.Type;

export const HarnessToolsErrorReason = Schema.Literals([
  "invalid",
  "not-found",
  "stale",
  "owner-confirmation-required",
  "unexpected",
]);
export type HarnessToolsErrorReason = typeof HarnessToolsErrorReason.Type;

export class HarnessToolsError extends Schema.TaggedError<HarnessToolsError>()(
  "HarnessToolsError",
  { operation: Schema.String, reason: HarnessToolsErrorReason, detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

// G1 New session

/** `folder` is null when the ticket's project has no linked folder yet. */
export const HarnessSessionPreview = Schema.Struct({
  code: Schema.String,
  title: Schema.String,
  stage: Schema.Number,
  stageLabel: Schema.NullOr(Schema.String),
  blockedReason: Schema.NullOr(Schema.String),
  project: Schema.NullOr(TicketProject),
  folder: Schema.NullOr(Schema.String),
  /** Why no chat can start on this computer, whatever the ticket. */
  cannotStart: Schema.optional(Schema.String),
});
export type HarnessSessionPreview = typeof HarnessSessionPreview.Type;

const CodeInput = Schema.Struct({ code: Schema.String });

/** `waiting`: it waits on the owner's answer. */
export const HarnessCoordinatorState = Schema.Literals(["working", "waiting", "idle"]);
export type HarnessCoordinatorState = typeof HarnessCoordinatorState.Type;

/** A ticket's open coordinator: its newest unarchived root session. */
export const HarnessTicketCoordinator = Schema.Struct({
  code: Schema.String,
  threadId: Schema.String,
  state: HarnessCoordinatorState,
});
export type HarnessTicketCoordinator = typeof HarnessTicketCoordinator.Type;

// T1 Night queue

export const HarnessQueueRow = Schema.Struct({
  code: Schema.String,
  title: Schema.String,
  project: Schema.NullOr(Schema.String),
  stage: Schema.Number,
  folder: Schema.NullOr(Schema.String),
  queueable: Schema.Boolean,
  reason: Schema.String,
});
export type HarnessQueueRow = typeof HarnessQueueRow.Type;

export const HarnessQueueStarted = Schema.Struct({
  code: Schema.String,
  status: Schema.Literals(["started", "skipped"]),
  reason: Schema.String,
  threadId: Schema.NullOr(Schema.String),
});
export type HarnessQueueStarted = typeof HarnessQueueStarted.Type;

export const HarnessQueueRun = Schema.Struct({
  date: Schema.String,
  code: Schema.String,
  title: Schema.String,
  threadId: Schema.String,
});
export type HarnessQueueRun = typeof HarnessQueueRun.Type;

// T2 Units board

export const HarnessUnitColumn = Schema.Literals(["working", "parked", "done", "merged"]);
export type HarnessUnitColumn = typeof HarnessUnitColumn.Type;

export const HarnessBoardUnit = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  branch: Schema.NullOr(Schema.String),
  /** The repository it works in, in a project with several. */
  repository: Schema.optionalKey(Schema.NullOr(Schema.String)),
  column: HarnessUnitColumn,
  note: Schema.String,
  /** Its own chat, known once it has ended for the first time. */
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** As in `HarnessUnitRow`: `cancelled` and `interrupted` were stopped, whatever the column. */
  end: HarnessUnitRow.fields.end,
});
export type HarnessBoardUnit = typeof HarnessBoardUnit.Type;

export const HarnessTicketBoard = Schema.Struct({
  ticket: Schema.String,
  coordinatorThreadId: Schema.String,
  units: Schema.Array(HarnessBoardUnit),
});
export type HarnessTicketBoard = typeof HarnessTicketBoard.Type;

// T5 Scheduled

/**
 * `on`: sealed to its current text. `waiting`: never approved. `switchedOff`: its text changed
 * after approval, so it went off. `needsCode`: no task code yet, so it cannot be approved.
 * `seen` is the digest an approve must send back; null without a code.
 */
export const HarnessScheduledState = Schema.Literals([
  "on",
  "off",
  "waiting",
  "switchedOff",
  "needsCode",
]);
export type HarnessScheduledState = typeof HarnessScheduledState.Type;

export const HarnessScheduledRow = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  prompt: Schema.String,
  enabled: Schema.Boolean,
  code: Schema.NullOr(Schema.String),
  state: HarnessScheduledState,
  note: Schema.NullOr(Schema.String),
  seen: Schema.NullOr(Schema.String),
  nextRunAt: Schema.NullOr(Schema.String),
  lastRunError: Schema.NullOr(Schema.String),
  /** Why it runs in no case, whatever the owner approved, and what works instead. */
  cannotRun: Schema.optionalKey(Schema.String),
});
export type HarnessScheduledRow = typeof HarnessScheduledRow.Type;

const ScheduledTaskInput = Schema.Struct({ taskId: Schema.String, code: Schema.String });

// T3 Client drafts

export const HarnessClientDraft = Schema.Struct({
  id: Schema.String,
  ticketCode: Schema.String,
  threadId: Schema.String,
  /** The chat's title. */
  chat: Schema.optionalKey(Schema.String),
  label: Schema.String,
  text: Schema.String,
  createdAt: Schema.String,
  /** Its post went out but Invoyer did not confirm it: check Invoyer before posting again. */
  unconfirmedAt: Schema.NullOr(Schema.String),
  /** Sent back unchanged on approve, so the post names exactly the draft the owner saw. */
  seen: Schema.String,
});
export type HarnessClientDraft = typeof HarnessClientDraft.Type;

export const HarnessToolsRpcs = RpcGroup.make(
  Rpc.make(M.sessionPreview, {
    payload: CodeInput,
    success: HarnessSessionPreview,
    error: HarnessToolsError,
  }),
  Rpc.make(M.queueRows, {
    payload: Schema.Struct({ date: Schema.String }),
    success: Schema.Array(HarnessQueueRow),
    error: HarnessToolsError,
  }),
  Rpc.make(M.queueStart, {
    payload: Schema.Struct({ date: Schema.String, codes: Schema.Array(Schema.String) }),
    success: Schema.Array(HarnessQueueStarted),
    error: HarnessToolsError,
  }),
  Rpc.make(M.queueRuns, {
    payload: Schema.Struct({ dates: Schema.Array(Schema.String) }),
    success: Schema.Array(HarnessQueueRun),
    error: HarnessToolsError,
  }),
  Rpc.make(M.unitsBoard, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessTicketBoard),
    error: HarnessToolsError,
  }),
  Rpc.make(M.scheduledList, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessScheduledRow),
    error: HarnessToolsError,
  }),
  /** The digest of the task's current text under `code`, for a task that had no code. */
  Rpc.make(M.scheduledView, {
    payload: ScheduledTaskInput,
    success: Schema.Struct({ seen: Schema.String }),
    error: HarnessToolsError,
  }),
  /** Fails with `stale` when the text changed since the owner read it. */
  Rpc.make(M.scheduledApprove, {
    payload: Schema.Struct({ taskId: Schema.String, code: Schema.String, seen: Schema.String }),
    success: Schema.Struct({}),
    error: HarnessToolsError,
  }),
  Rpc.make(M.scheduledRevoke, {
    payload: Schema.Struct({ taskId: Schema.String }),
    success: Schema.Struct({}),
    error: HarnessToolsError,
  }),
  Rpc.make(M.draftsList, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessClientDraft),
    error: HarnessToolsError,
  }),
  /** Posts `text` (the shown, maybe edited text) client-visible, then drops the draft; "stale" when it changed since `seen`. */
  Rpc.make(M.draftsApprove, {
    payload: Schema.Struct({ id: Schema.String, text: Schema.String, seen: Schema.String }),
    success: TicketWriteResult,
    error: HarnessToolsError,
  }),
  /** Drops the draft; "stale" when it changed since `seen`, "invalid" for a card that is no draft. */
  Rpc.make(M.draftsDiscard, {
    payload: Schema.Struct({ id: Schema.String, seen: Schema.String }),
    success: Schema.Struct({}),
    error: HarnessToolsError,
  }),
  Rpc.make(M.runList, {
    payload: Schema.Struct({}),
    success: HarnessRunList,
    error: HarnessToolsError,
  }),
  /** Runs the listed command by id; the client never sends command text. */
  Rpc.make(M.runStart, {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Struct({}),
    error: HarnessToolsError,
  }),
  /** Stops only a process this server started; anything else is left alone. */
  Rpc.make(M.runStop, {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Struct({}),
    error: HarnessToolsError,
  }),
  Rpc.make(M.runLog, {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Array(Schema.String),
    error: HarnessToolsError,
  }),
  /** Opens the ticket's coordinator (`reopened`), or starts one in its linked folder. */
  Rpc.make(M.sessionContinue, {
    payload: CodeInput,
    success: Schema.Struct({ threadId: Schema.String, reopened: Schema.Boolean }),
    error: HarnessToolsError,
  }),
  Rpc.make(M.ticketCoordinators, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessTicketCoordinator),
    error: HarnessToolsError,
  }),
);
