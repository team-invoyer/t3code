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
} as const;

export const HARNESS_GATE_RPC_SCOPES = {
  [HARNESS_GATE_WS_METHODS.snapshot]: AuthOrchestrationReadScope,
  [HARNESS_GATE_WS_METHODS.distrust]: AuthAccessWriteScope,
  [HARNESS_GATE_WS_METHODS.revokeSession]: AuthAccessWriteScope,
} as const;

export const HarnessGateLogRow = Schema.Struct({
  threadId: Schema.String,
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
    Schema.Struct({ threadId: Schema.String, tool: Schema.String, host: Schema.String }),
  ),
});
export type HarnessGateSnapshot = typeof HarnessGateSnapshot.Type;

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
);
