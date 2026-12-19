import {
  HARNESS_ACCOUNT_WS_METHODS,
  HarnessAccountError,
  HarnessAccountRpcs,
  type HarnessAccountErrorReason,
  type HarnessAccountView,
} from "@t3tools/contracts/harnessAccounts";
import * as Effect from "effect/Effect";

import { AccountRouter } from "./AccountRouter.ts";
import type { Account } from "./router.ts";
import { ROLLOVER_AT, SWITCH_AT } from "./router.ts";

// Built field by field so nothing the router adds to an account later can reach the wire.
const view = (account: Account): HarnessAccountView => ({
  id: account.id,
  label: account.label,
  kind: account.kind,
  reservedFor: account.reservedFor,
  identity: account.identity,
  meter: account.meter,
});

const reasonOf = (tag: string): HarnessAccountErrorReason =>
  tag === "KeychainError" ? "keychain" : tag === "AccountRefused" ? "refused" : "store";

// Router and Keychain errors never hold the token: their messages name the operation only.
const toRpcError =
  (operation: string) =>
  (error: { readonly _tag: string; readonly message: string }): HarnessAccountError =>
    new HarnessAccountError({ operation, reason: reasonOf(error._tag), detail: error.message });

const invalid = (operation: string, detail: string) =>
  Effect.fail(new HarnessAccountError({ operation, reason: "invalid", detail }));

export const harnessAccountRpcHandlers = HarnessAccountRpcs.toLayer(
  Effect.gen(function* () {
    const router = yield* AccountRouter;
    return HarnessAccountRpcs.of({
      [HARNESS_ACCOUNT_WS_METHODS.list]: () =>
        router.list().pipe(
          Effect.map((accounts) => ({
            accounts: accounts.map(view),
            switchAt: SWITCH_AT,
            rolloverAt: ROLLOVER_AT,
          })),
          Effect.mapError(toRpcError("list")),
        ),
      [HARNESS_ACCOUNT_WS_METHODS.add]: (input) => {
        const token = input.token.trim();
        if (token === "" || /\s/.test(token)) {
          return invalid("add", "Paste the whole token that claude setup-token printed.");
        }
        if (input.label.trim() === "") return invalid("add", "Give the account a name.");
        return router
          .addTokenAccount({
            label: input.label,
            reservedFor: input.reservedFor,
            token,
            identity: input.identity,
          })
          .pipe(Effect.map(view), Effect.mapError(toRpcError("add")));
      },
      [HARNESS_ACCOUNT_WS_METHODS.remove]: ({ accountId }) =>
        router.removeAccount(accountId).pipe(Effect.mapError(toRpcError("remove"))),
      [HARNESS_ACCOUNT_WS_METHODS.setIdentity]: ({ accountId, identity }) =>
        router.setIdentity(accountId, identity).pipe(Effect.mapError(toRpcError("setIdentity"))),
      [HARNESS_ACCOUNT_WS_METHODS.pin]: ({ threadId, accountId }) =>
        router.setPin(threadId, accountId).pipe(Effect.mapError(toRpcError("pin"))),
    });
  }),
);
