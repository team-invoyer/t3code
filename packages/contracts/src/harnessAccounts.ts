/**
 * A token account's sign-in token travels once, client to server, in `add`, and a login's one-time
 * code once in `completeLogin`; no success or error schema here has a field that could carry either
 * back. The server keeps tokens in the macOS Keychain, and Claude Code keeps a login's own sign-in.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderAuthState, SetupOperationId } from "./providerSetup.ts";

export const HARNESS_ACCOUNT_WS_METHODS = {
  list: "harnessAccounts.list",
  add: "harnessAccounts.add",
  remove: "harnessAccounts.remove",
  setIdentity: "harnessAccounts.setIdentity",
  pin: "harnessAccounts.pin",
  markSignedIn: "harnessAccounts.markSignedIn",
  addLogin: "harnessAccounts.addLogin",
  startLogin: "harnessAccounts.startLogin",
  completeLogin: "harnessAccounts.completeLogin",
  cancelLogin: "harnessAccounts.cancelLogin",
  watchLogin: "harnessAccounts.watchLogin",
  confirmLogin: "harnessAccounts.confirmLogin",
  openAi: "harnessAccounts.openAi",
  startOpenAiSignIn: "harnessAccounts.startOpenAiSignIn",
  cancelOpenAiSignIn: "harnessAccounts.cancelOpenAiSignIn",
  watchOpenAiSignIn: "harnessAccounts.watchOpenAiSignIn",
  signOutOpenAi: "harnessAccounts.signOutOpenAi",
} as const;

export const HARNESS_ACCOUNT_RPC_SCOPES = {
  [HARNESS_ACCOUNT_WS_METHODS.list]: AuthOrchestrationReadScope,
  [HARNESS_ACCOUNT_WS_METHODS.add]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.remove]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.setIdentity]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.pin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.markSignedIn]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.addLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.startLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.completeLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.cancelLogin]: AuthAccessWriteScope,
  // Its state carries the sign-in link.
  [HARNESS_ACCOUNT_WS_METHODS.watchLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.confirmLogin]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.openAi]: AuthOrchestrationReadScope,
  [HARNESS_ACCOUNT_WS_METHODS.startOpenAiSignIn]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.cancelOpenAiSignIn]: AuthAccessWriteScope,
  // Its state carries the sign-in link and the device code.
  [HARNESS_ACCOUNT_WS_METHODS.watchOpenAiSignIn]: AuthAccessWriteScope,
  [HARNESS_ACCOUNT_WS_METHODS.signOutOpenAi]: AuthAccessWriteScope,
} as const;

/**
 * Owner rule: these tickets run only on an account reserved for them, also while there is none.
 * Any other prefix is reserved only as long as an account carries it.
 */
export const ALWAYS_RESERVED_TICKET_PREFIXES: ReadonlyArray<string> = ["BRC"];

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

/** Whether the account's Chrome answered when a chat last used it; `at` is epoch seconds. */
export const HarnessAccountChrome = Schema.Struct({
  state: Schema.Literals(["answered", "missing", "unused"]),
  at: Schema.NullOr(Schema.Number),
});
export type HarnessAccountChrome = typeof HarnessAccountChrome.Type;

export const HarnessAccountView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** `signedIn` has Chrome: Main (`main`, the login of the shared ~/.claude) and every login. */
  kind: Schema.Literals(["signedIn", "token"]),
  /** A ticket prefix such as "BRC": the account takes only that prefix's tickets, and they only it. */
  reservedFor: Schema.NullOr(Schema.String),
  /** Who the owner said or confirmed it signs in as. */
  identity: Schema.NullOr(HarnessAccountIdentity),
  /** The email a `signedIn` account is signed in as right now; absent from older servers. */
  signedInAs: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Null for a token account; absent from older servers. */
  chrome: Schema.optionalKey(Schema.NullOr(HarnessAccountChrome)),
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

/** `utilization` is 0..1, `resetsAt` epoch seconds, null when OpenAI does not say. */
export const HarnessOpenAiWindow = Schema.Struct({
  kind: Schema.Literals(["session", "weekly", "monthly"]),
  utilization: Schema.Number,
  resetsAt: Schema.NullOr(Schema.Number),
});
export type HarnessOpenAiWindow = typeof HarnessOpenAiWindow.Type;

/**
 * Who the Codex program on this computer is signed in as. It only reviews pull requests for
 * security, so it is no `HarnessAccountView`: what counts or picks accounts must never find it.
 */
export const HarnessOpenAiAccount = Schema.Struct({
  /** `otherSignIn`: with an API key or a cloud provider, which would cost extra for each review. */
  state: Schema.Literals(["signedIn", "signedOut", "otherSignIn", "notInstalled"]),
  email: Schema.NullOr(Schema.String),
  /** The plan as OpenAI names it, such as "ChatGPT Plus". */
  plan: Schema.NullOr(Schema.String),
  /** Null when Codex could not read them, and unless signed in. */
  windows: Schema.NullOr(Schema.Array(HarnessOpenAiWindow)),
});
export type HarnessOpenAiAccount = typeof HarnessOpenAiAccount.Type;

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

export const HarnessLoginAddInput = Schema.Struct({
  label: Schema.String.check(Schema.isMaxLength(64)),
  reservedFor: Schema.NullOr(Schema.String.check(Schema.isMaxLength(16))),
});
export type HarnessLoginAddInput = typeof HarnessLoginAddInput.Type;

export const HarnessLoginStartInput = Schema.Struct({
  accountId: Schema.String,
  /** `server`: the browser runs on the server's Mac, so the sign-in finishes without a code. */
  callbackMode: Schema.Literals(["server", "client"]),
});
export type HarnessLoginStartInput = typeof HarnessLoginStartInput.Type;

export const HarnessLoginCompleteInput = Schema.Struct({
  accountId: Schema.String,
  flowId: SetupOperationId,
  /** The one-time code claude.ai shows. Passed on to Claude Code; never logged or sent back. */
  callbackUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
});
export type HarnessLoginCompleteInput = typeof HarnessLoginCompleteInput.Type;

export const HarnessLoginCancelInput = Schema.Struct({
  accountId: Schema.String,
  flowId: SetupOperationId,
});
export type HarnessLoginCancelInput = typeof HarnessLoginCancelInput.Type;

export const HarnessOpenAiSignInInput = Schema.Struct({
  callbackMode: HarnessLoginStartInput.fields.callbackMode,
});
export type HarnessOpenAiSignInInput = typeof HarnessOpenAiSignInInput.Type;

export const HarnessLoginConfirmInput = Schema.Struct({
  accountId: Schema.String,
  /** Who the page showed: somebody else may have signed in since. */
  email: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
});
export type HarnessLoginConfirmInput = typeof HarnessLoginConfirmInput.Type;

export const HarnessAccountRpcs = RpcGroup.make(
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.list, {
    /** `measure`: the owner opened the page, so limits older than some minutes are read first. */
    payload: Schema.Struct({ measure: Schema.optionalKey(Schema.Boolean) }),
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
  /** An extra account with its own Chrome. Nothing runs on it before `confirmLogin`. */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.addLogin, {
    payload: HarnessLoginAddInput,
    success: HarnessAccountView,
    error: HarnessAccountError,
  }),
  /** Starts Claude Code's own sign-in for a login; stops the chats that run on it first. */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.startLogin, {
    payload: HarnessLoginStartInput,
    success: ProviderAuthState,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.completeLogin, {
    payload: HarnessLoginCompleteInput,
    success: ProviderAuthState,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.cancelLogin, {
    payload: HarnessLoginCancelInput,
    success: ProviderAuthState,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.watchLogin, {
    payload: AccountIdInput,
    success: ProviderAuthState,
    error: HarnessAccountError,
    stream: true,
  }),
  /**
   * "Use this account": what the login is signed in as becomes what it must stay signed in as.
   * Refused when that is no longer `email`.
   */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.confirmLogin, {
    payload: HarnessLoginConfirmInput,
    success: HarnessAccountView,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.openAi, {
    payload: Schema.Struct({}),
    success: HarnessOpenAiAccount,
    error: HarnessAccountError,
  }),
  /** Codex's own sign-in with ChatGPT; it has no way to give it an API key. */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.startOpenAiSignIn, {
    payload: HarnessOpenAiSignInInput,
    success: ProviderAuthState,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.cancelOpenAiSignIn, {
    payload: Schema.Struct({ flowId: SetupOperationId }),
    success: ProviderAuthState,
    error: HarnessAccountError,
  }),
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.watchOpenAiSignIn, {
    payload: Schema.Struct({}),
    success: ProviderAuthState,
    error: HarnessAccountError,
    stream: true,
  }),
  /** Signs Codex out on that computer, for every program that uses it. */
  Rpc.make(HARNESS_ACCOUNT_WS_METHODS.signOutOpenAi, {
    payload: Schema.Struct({}),
    success: Schema.Void,
    error: HarnessAccountError,
  }),
);
