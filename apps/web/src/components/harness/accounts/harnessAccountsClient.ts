import type {
  HarnessAccountAddInput,
  HarnessAccountIdentity,
  HarnessAccountList,
  HarnessAccountView,
} from "@t3tools/contracts/harnessAccounts";
import { createContext, useContext } from "react";

export type HarnessDataState<A> =
  /** The server does not serve this data yet (RPC not wired). */
  | { readonly kind: "unwired" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly detail: string }
  | { readonly kind: "ready"; readonly value: A };

/** Every write goes to the server; the token passes through `add` once and is never read back. */
export interface HarnessAccountsClient {
  readonly accounts: HarnessDataState<HarnessAccountList>;
  readonly add: (input: HarnessAccountAddInput) => Promise<HarnessAccountView>;
  readonly remove: (accountId: string) => Promise<void>;
  readonly setIdentity: (
    accountId: string,
    identity: HarnessAccountIdentity | null,
  ) => Promise<void>;
  /** Clears a signed-out mark at once; null when this device may not (owner only). */
  readonly markSignedIn: ((accountId: string) => Promise<void>) | null;
}

const notWired = () => Promise.reject(new Error("Accounts are not served by this server yet."));

const UNWIRED_ACCOUNTS_CLIENT: HarnessAccountsClient = {
  accounts: { kind: "unwired" },
  add: notWired,
  remove: notWired,
  setIdentity: notWired,
  markSignedIn: null,
};

export const HarnessAccountsClientContext =
  createContext<HarnessAccountsClient>(UNWIRED_ACCOUNTS_CLIENT);

export function useHarnessAccountsClient(): HarnessAccountsClient {
  return useContext(HarnessAccountsClientContext);
}
