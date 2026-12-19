/**
 * Harness Claude accounts (screens 05 Accounts & usage, 05b Add account, T6 Usage). A token
 * account's sign-in token travels once, client to server, in `add`; the server keeps it in the
 * macOS Keychain and no success or error schema here has a field that could carry it back.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";

export const HARNESS_ACCOUNT_WS_METHODS = {
  list: "harnessAccounts.list",
  add: "harnessAccounts.add",
  remove: "harnessAccounts.remove",
  setIdentity: "harnessAccounts.setIdentity",
  pin: "harnessAccounts.pin",
  markSignedIn: "harnessAccounts.markSignedIn",
} as const;

export const HARNESS_ACCOUNT_RPC_SCOPES = {
  [HARNESS_ACCOUNT_WS_METHODS.list]: AuthOrchestrationReadScope,
  [HARNESS_ACCOUNT_WS_METHODS.add]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.remove]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.setIdentity]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.pin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.markSignedIn]: AuthAccessWriteScope,
} as const;

/** `utilization` is 0..1, `resetsAt` epoch seconds. */
export const HarnessUsageWindow = Schema.Struct({
  utilization: Schema.Number,
  resetsAt: Schema.Number,
});
export type HarnessUsageWindow = typeof HarnessUsageWindow.Type;

export const HarnessAccountIdentity = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  organizationId: Schema.NullOr(Schema.String),
});
export type HarnessAccountIdentity = typeof HarnessAccountIdentity.Type;

export const HarnessAccountView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** `signedIn` is the claude.ai login of the shared ~/.claude, the only one with Chrome. */
  kind: Schema.Literals(["signedIn", "token"]),
  /** A ticket prefix such as "BRC": the account takes only that prefix's tickets, and they only it. */
  reservedFor: Schema.NullOr(Schema.String),
  identity: Schema.NullOr(HarnessAccountIdentity),
  meter: Schema.Struct({
    fiveHour: Schema.NullOr(HarnessUsageWindow),
    sevenDay: Schema.NullOr(HarnessUsageWindow),
    status: Schema.Literals(["usable", "low", "dry", "needsSignIn"]),
    updatedAt: Schema.NullOr(Schema.Number),
  }),
});
export type HarnessAccountView = typeof HarnessAccountView.Type;

export const HarnessAccountList = Schema.Struct({
  accounts: Schema.Array(HarnessAccountView),
  /** The 5 h window share at which a session moves to the account with most headroom. */
  switchAt: Schema.Number,
  /** The context fill at which a session hands over to a fresh one. */
  rolloverAt: Schema.Number,
});
export type HarnessAccountList = typeof HarnessAccountList.Type;

export const HarnessAccountErrorReason = Schema.Literals([
  "invalid",
  "refused",
  "keychain",
  "store",
]);
export type HarnessAccountErrorReason = typeof HarnessAccountErrorReason.Type;

export class HarnessAccountError extends Schema.TaggedError<HarnessAccountError>()(
  "HarnessAccountError",
  { operation: Schema.String, reason: HarnessAccountErrorReason, detail: Schema.String },
) {
  override get message(): string {
    return `Account ${this.operation} failed: ${this.detail}`;
  }
}

export const HarnessAccountAddInput = Schema.Struct({
  label: Schema.String.check(Schema.isMaxLength(64)),
  reservedFor: Schema.NullOr(Schema.String.check(Schema.isMaxLength(16))),
  /** The `claude setup-token` OAuth token. Stored in Keychain; never sent back. */
  token: Schema.String.check(Schema.isMaxLength(4_096)),
  identity: Schema.NullOr(HarnessAccountIdentity),
});
export type HarnessAccountAddInput = typeof HarnessAccountAddInput.Type;

const AccountIdInput = Schema.Struct({ accountId: Schema.String });

export const HarnessAccountRpcs = RpcGroup.make(
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.list, {
    payload: Schema.Struct({}),
    success: HarnessAccountList,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.add, {
    payload: HarnessAccountAddInput,
    success: HarnessAccountView,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.remove, {
    payload: AccountIdInput,
    success: Schema.Void,
    error: HarnessAccountError,
  }),
  /** The BRC email/org a reserved account signs in as, so Chrome's login is recognised as it. */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.setIdentity, {
    payload: Schema.Struct({
      accountId: Schema.String,
      identity: Schema.NullOr(HarnessAccountIdentity),
    }),
    success: Schema.Void,
    error: HarnessAccountError,
  }),
  /** Pins a session to an account while it has room; null unpins. */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.pin, {
    payload: Schema.Struct({ threadId: Schema.String, accountId: Schema.NullOr(Schema.String) }),
    success: Schema.Void,
    error: HarnessAccountError,
  }),
  /** The owner signed the account in again: its signed-out mark clears now, not at the next retry. */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.markSignedIn, {
    payload: AccountIdInput,
    success: Schema.Void,
    error: HarnessAccountError,
  }),
);
