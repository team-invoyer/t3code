/**
 * Harness 1Password bridge status and lock. Values never cross this wire: the status says only
 * whether the in-memory vault cache is warm and until when. Lock wipes it; the next fill asks
 * for Touch ID again.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";

export const CREDENTIALS_WS_METHODS = {
  credentialsStatus: "credentials.status",
  credentialsLock: "credentials.lock",
} as const;

export const CREDENTIALS_RPC_SCOPES = {
  [CREDENTIALS_WS_METHODS.credentialsStatus]: AuthOrchestrationReadScope,
  [CREDENTIALS_WS_METHODS.credentialsLock]: AuthAccessWriteScope,
} as const;

/** `unlockedUntil` is an ISO time, or null when the cache is cold (locked). */
export const CredentialsStatus = Schema.Struct({ unlockedUntil: Schema.NullOr(Schema.String) });
export type CredentialsStatus = typeof CredentialsStatus.Type;

export const CredentialsRpcs = RpcGroup.make(
  Rpc.make(CREDENTIALS_WS_METHODS.credentialsStatus, {
    payload: Schema.Struct({}),
    success: CredentialsStatus,
  }),
  Rpc.make(CREDENTIALS_WS_METHODS.credentialsLock, {
    payload: Schema.Struct({}),
    success: CredentialsStatus,
  }),
);
