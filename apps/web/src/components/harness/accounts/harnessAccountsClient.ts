import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import type {
  HarnessAccountAddInput,
  HarnessAccountIdentity,
  HarnessAccountList,
  HarnessAccountView,
  HarnessLoginAddInput,
} from "@t3tools/contracts/harnessAccounts";
import { createContext, useContext } from "react";

export type HarnessDataState<A> =
  /** The server does not serve this data yet (RPC not wired). */
  | { readonly kind: "unwired" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly detail: string }
  | { readonly kind: "ready"; readonly value: A };

/** Adding a login (an extra account with its own Chrome) and signing it in. */
export interface HarnessLoginsClient {
  readonly add: (input: HarnessLoginAddInput) => Promise<HarnessAccountView>;
  readonly start: (accountId: string) => Promise<void>;
  /** The one-time code passes through once and is never read back. */
  readonly complete: (accountId: string, flowId: string, code: string) => Promise<void>;
  readonly cancel: (accountId: string, flowId: string) => Promise<void>;
  /** `email` is who the owner saw; refused when somebody else is signed in by then. */
  readonly confirm: (accountId: string, email: string) => Promise<void>;
  /** Tells the sign-in's state now and after every change; returns the unsubscribe. */
  readonly watch: (
    accountId: string,
    onState: (state: ProviderAuthState) => void,
    onFailed: (detail: string) => void,
  ) => () => void;
  /** `accounts` may be 30 s old; this asks the server who is signed in right now. */
  readonly fetchList: () => Promise<ReadonlyArray<HarnessAccountView>>;
}

/**
 * Every write goes to the server; the token passes through `add` once and is never read back.
 * Writes are null when this device may not (owner only).
 */
export interface HarnessAccountsClient {
  readonly accounts: HarnessDataState<HarnessAccountList>;
  readonly add: ((input: HarnessAccountAddInput) => Promise<HarnessAccountView>) | null;
  readonly remove: ((accountId: string) => Promise<void>) | null;
  readonly setIdentity:
    | ((accountId: string, identity: HarnessAccountIdentity | null) => Promise<void>)
    | null;
  /** Clears a signed-out mark at once. */
  readonly markSignedIn: ((accountId: string) => Promise<void>) | null;
  /** Also null when the server is too old to know logins. */
  readonly logins: HarnessLoginsClient | null;
}

const notWired = () => Promise.reject(new Error("Accounts are not served by this server yet."));

const UNWIRED_ACCOUNTS_CLIENT: HarnessAccountsClient = {
  accounts: { kind: "unwired" },
  add: notWired,
  remove: notWired,
  setIdentity: notWired,
  markSignedIn: null,
  logins: null,
};

export const HarnessAccountsClientContext =
  createContext<HarnessAccountsClient>(UNWIRED_ACCOUNTS_CLIENT);

export function useHarnessAccountsClient(): HarnessAccountsClient {
  return useContext(HarnessAccountsClientContext);
}
