/**
 * Harness "Sessions" (screen 04): which account each thread runs on, and each account's meter.
 * Thread state itself comes from the regular thread shells.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthOrchestrationReadScope } from "./auth.ts";

export const HARNESS_SESSIONS_WS_METHODS = {
  accounts: "harnessSessions.accounts",
  readyToArchive: "harnessSessions.readyToArchive",
} as const;

export const HARNESS_SESSIONS_RPC_SCOPES = {
  [HARNESS_SESSIONS_WS_METHODS.accounts]: AuthOrchestrationReadScope,
  [HARNESS_SESSIONS_WS_METHODS.readyToArchive]: AuthOrchestrationReadScope,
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
);
