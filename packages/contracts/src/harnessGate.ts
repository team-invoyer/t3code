/**
 * The Harness server gate's owner surface (screen T9 Servers): what shell commands reached a
 * server and how they were answered, the hosts trusted for reading, and the per-session
 * allowances. Trusting happens on a gate question; here the owner only takes trust away.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";

export const HARNESS_GATE_WS_METHODS = {
  snapshot: "harnessGate.snapshot",
  distrust: "harnessGate.distrust",
  revokeSession: "harnessGate.revokeSession",
  report: "harnessGate.report",
} as const;

export const HARNESS_GATE_RPC_SCOPES = {
  [HARNESS_GATE_WS_METHODS.snapshot]: AuthOrchestrationReadScope,
  [HARNESS_GATE_WS_METHODS.distrust]: AuthAccessWriteScope,
  [HARNESS_GATE_WS_METHODS.revokeSession]: AuthAccessWriteScope,
  [HARNESS_GATE_WS_METHODS.report]: AuthOrchestrationReadScope,
} as const;

/** The chat's name, archived or not; absent when it is gone. Clients never show the thread's id. */
const ChatTitle = { title: Schema.optionalKey(Schema.String) };

export const HarnessGateLogRow = Schema.Struct({
  threadId: Schema.String,
  ...ChatTitle,
  command: Schema.String,
  hosts: Schema.Array(Schema.String),
  status: Schema.Literals([
    "allowed_once",
    "allowed_for_session",
    "denied",
    "closed",
    "auto_allowed",
    "refused",
  ]),
  reason: Schema.NullOr(Schema.String),
  /** Epoch milliseconds. */
  at: Schema.Number,
});
export type HarnessGateLogRow = typeof HarnessGateLogRow.Type;

export const HarnessGateHost = Schema.Struct({ tool: Schema.String, host: Schema.String });
export type HarnessGateHost = typeof HarnessGateHost.Type;

export const HarnessGateSnapshot = Schema.Struct({
  /** Newest first. */
  log: Schema.Array(HarnessGateLogRow),
  trusted: Schema.Array(HarnessGateHost),
  allows: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      ...ChatTitle,
      tool: Schema.String,
      host: Schema.String,
    }),
  ),
});
export type HarnessGateSnapshot = typeof HarnessGateSnapshot.Type;

/** The gate's own rules, then the owner's Claude hooks. */
export const HarnessRule = Schema.Literals([
  "servers",
  "outside",
  "worktree",
  "merge",
  "secrets",
  "noCommand",
  "signOff",
  "pushGuard",
  "prGuard",
  "productionSmoke",
  "smokeTest",
  "pestCap",
]);
export type HarnessRule = typeof HarnessRule.Type;

/** What was refused, by rule. It never carries a command: only counts and masked reasons. */
export const HarnessRulesReport = Schema.Struct({
  days: Schema.Int,
  refusals: Schema.Int,
  /** Since when the owner's hooks are counted, epoch milliseconds. */
  hooksSince: Schema.Number,
  /** Rules that refused or asked in these days, most refusals first. */
  rows: Schema.Array(
    Schema.Struct({
      rule: HarnessRule,
      /** The owner's hook file, or null for the app's own gate. */
      source: Schema.NullOr(Schema.String),
      /** Refused by the rule or declined by the owner. */
      count: Schema.Int,
      /** Questions the rule put to the owner, answered or not. */
      asked: Schema.Int,
      /** Questions the owner answered with yes. What the gate lets through on its own is not here. */
      letThrough: Schema.Int,
      lastReason: Schema.NullOr(Schema.String),
      /** When the last reason was given; without a reason, when the rule last refused or asked. */
      lastAt: Schema.Number,
    }),
  ),
});
export type HarnessRulesReport = typeof HarnessRulesReport.Type;

export class HarnessGateRpcError extends Schema.TaggedError<HarnessGateRpcError>()(
  "HarnessGateRpcError",
  { operation: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Gate ${this.operation} failed: ${this.detail}`;
  }
}

export const HarnessGateRpcs = RpcGroup.make(
  Rpc.make(HARNESS_GATE_WS_METHODS.snapshot, {
    payload: Schema.Struct({}),
    success: HarnessGateSnapshot,
  }),
  /** `removed` is false when the host was not trusted (already removed). */
  Rpc.make(HARNESS_GATE_WS_METHODS.distrust, {
    payload: HarnessGateHost,
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: HarnessGateRpcError,
  }),
  /** Drops every "allow for this session" the session has; its next server command asks again. */
  Rpc.make(HARNESS_GATE_WS_METHODS.revokeSession, {
    payload: Schema.Struct({ threadId: Schema.String }),
    success: Schema.Void,
  }),
  /** The gate log keeps 30 days. */
  Rpc.make(HARNESS_GATE_WS_METHODS.report, {
    payload: Schema.Struct({
      days: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })),
    }),
    success: HarnessRulesReport,
  }),
);
