import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  HARNESS_ACCOUNT_WS_METHODS,
  HarnessAccountError,
  HarnessAccountRpcs,
  type HarnessAccountErrorReason,
  type HarnessAccountView,
} from "@t3tools/contracts/harnessAccounts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { AccountLogins } from "./AccountLogins.ts";
import { AccountRouter, nowSeconds } from "./AccountRouter.ts";
import { currentMeter } from "./meter.ts";
import { OpenAiAccount } from "./OpenAiAccount.ts";
import type { Account, ChromeSeen } from "./router.ts";
import { isLogin, ROLLOVER_AT, SWITCH_AT } from "./router.ts";

// Built field by field so nothing the router adds to an account later can reach the wire.
const view = (
  account: Account,
  /** Epoch seconds: a mark or a window that is over is not shown as if it still counted. */
  now: number,
  seen: {
    readonly signedInAs?: string | null | undefined;
    readonly chrome?: ChromeSeen | undefined;
  } = {},
): HarnessAccountView => ({
  id: account.id,
  label: account.label,
  kind: account.kind,
  reservedFor: account.reservedFor,
  identity: account.identity,
  // Always there, null when unknown: the page takes a missing key for a server without logins.
  signedInAs: seen.signedInAs ?? null,
  chrome: account.kind === "signedIn" ? (seen.chrome ?? { state: "unused", at: null }) : null,
  meter: currentMeter(account.meter, now),
});

const REFUSALS = ["AccountChangeRefused", "ProviderSetupError"];
const reasonOf = (tag: string): HarnessAccountErrorReason =>
  tag === "KeychainError" ? "keychain" : REFUSALS.includes(tag) ? "refused" : "store";

// The page shows `detail` alone, so it is a whole sentence. Router and Keychain errors never hold
// the token; a store error does name the file's path, which stays in the trace.
const toRpcError =
  (operation: string) =>
  (error: { readonly _tag: string; readonly message: string }): HarnessAccountError => {
    const reason = reasonOf(error._tag);
    const detail =
      reason === "store"
        ? "Resolver could not read or save its accounts. Try again."
        : error.message;
    return new HarnessAccountError({ operation, reason, detail });
  };

const invalid = (operation: string, detail: string) =>
  Effect.fail(new HarnessAccountError({ operation, reason: "invalid", detail }));

export const harnessAccountRpcHandlers = (currentSession: {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) =>
  HarnessAccountRpcs.toLayer(
    Effect.gen(function* () {
      const router = yield* AccountRouter;
      const logins = yield* AccountLogins;
      const openAi = yield* OpenAiAccount;
      /** An agent's connection may neither declare an account signed in nor change a login. */
      const ownerOnly = Effect.fnUntraced(function* (operation: string) {
        if (mintOwnerConfirmation(currentSession) !== null) return;
        return yield* new HarnessAccountError({
          operation,
          reason: "refused",
          detail: "Only the owner's paired device can send this.",
        });
      });
      const viewNow = (account: Account) =>
        Effect.all([router.signedInAs(), router.chromeSeen(), nowSeconds]).pipe(
          Effect.map(([signedInAs, chrome, now]) =>
            view(account, now, { signedInAs: signedInAs[account.id], chrome: chrome[account.id] }),
          ),
        );
      const flowOwner = { ownerSessionId: currentSession.sessionId };
      const forOwner = <A>(
        operation: string,
        effect: Effect.Effect<A, { readonly _tag: string; readonly message: string }>,
      ) => Effect.andThen(ownerOnly(operation), Effect.mapError(effect, toRpcError(operation)));
      return HarnessAccountRpcs.of({
        [HARNESS_ACCOUNT_WS_METHODS.list]: ({ measure }) =>
          Effect.andThen(
            measure === true ? router.askLimits() : Effect.void,
            Effect.all([router.list(), router.signedInAs(), router.chromeSeen(), nowSeconds]),
          ).pipe(
            Effect.map(([accounts, signedInAs, chrome, now]) => ({
              accounts: accounts.map((account) =>
                view(account, now, {
                  signedInAs: signedInAs[account.id],
                  chrome: chrome[account.id],
                }),
              ),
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
            .pipe(Effect.zipWith(nowSeconds, view), Effect.mapError(toRpcError("add")));
        },
        [HARNESS_ACCOUNT_WS_METHODS.remove]: Effect.fn("HarnessAccountRpcs.remove")(function* ({
          accountId,
        }) {
          const accounts = yield* router.list().pipe(Effect.mapError(toRpcError("remove")));
          if (!accounts.some((account) => account.id === accountId && isLogin(account))) {
            return yield* router
              .removeAccount(accountId)
              .pipe(Effect.mapError(toRpcError("remove")));
          }
          yield* ownerOnly("remove");
          yield* logins.remove(accountId).pipe(Effect.mapError(toRpcError("remove")));
        }),
        [HARNESS_ACCOUNT_WS_METHODS.setIdentity]: ({ accountId, identity }) =>
          router.setIdentity(accountId, identity).pipe(Effect.mapError(toRpcError("setIdentity"))),
        [HARNESS_ACCOUNT_WS_METHODS.pin]: ({ threadId, accountId }) =>
          router.setPin(threadId, accountId).pipe(Effect.mapError(toRpcError("pin"))),
        [HARNESS_ACCOUNT_WS_METHODS.markSignedIn]: Effect.fn("HarnessAccountRpcs.markSignedIn")(
          function* ({ accountId }) {
            yield* ownerOnly("markSignedIn");
            const accounts = yield* router.list().pipe(Effect.mapError(toRpcError("markSignedIn")));
            if (!accounts.some((account) => account.id === accountId)) {
              return yield* invalid("markSignedIn", "That account is gone.");
            }
            yield* router.markSignedIn(accountId).pipe(Effect.mapError(toRpcError("markSignedIn")));
          },
        ),
        [HARNESS_ACCOUNT_WS_METHODS.addLogin]: (input) =>
          forOwner("addLogin", Effect.flatMap(logins.add(input), viewNow)),
        [HARNESS_ACCOUNT_WS_METHODS.startLogin]: (input) =>
          forOwner("startLogin", logins.start({ ...input, ...flowOwner })),
        [HARNESS_ACCOUNT_WS_METHODS.completeLogin]: (input) =>
          forOwner("completeLogin", logins.complete({ ...input, ...flowOwner })),
        [HARNESS_ACCOUNT_WS_METHODS.cancelLogin]: (input) =>
          forOwner("cancelLogin", logins.cancel({ ...input, ...flowOwner })),
        [HARNESS_ACCOUNT_WS_METHODS.watchLogin]: (input) =>
          Stream.unwrap(
            Effect.as(
              ownerOnly("watchLogin"),
              logins
                .watch({ ...input, ...flowOwner })
                .pipe(Stream.mapError(toRpcError("watchLogin"))),
            ),
          ),
        [HARNESS_ACCOUNT_WS_METHODS.confirmLogin]: (input) =>
          forOwner("confirmLogin", Effect.flatMap(logins.confirm(input), viewNow)),
        [HARNESS_ACCOUNT_WS_METHODS.openAi]: () =>
          openAi.read.pipe(Effect.mapError(toRpcError("openAi"))),
        [HARNESS_ACCOUNT_WS_METHODS.startOpenAiSignIn]: (input) =>
          forOwner("startOpenAiSignIn", openAi.start({ ...input, ...flowOwner })),
        [HARNESS_ACCOUNT_WS_METHODS.cancelOpenAiSignIn]: (input) =>
          forOwner("cancelOpenAiSignIn", openAi.cancel({ ...input, ...flowOwner })),
        [HARNESS_ACCOUNT_WS_METHODS.watchOpenAiSignIn]: () =>
          Stream.unwrap(
            Effect.as(ownerOnly("watchOpenAiSignIn"), openAi.watch(currentSession.sessionId)),
          ),
        [HARNESS_ACCOUNT_WS_METHODS.signOutOpenAi]: () => forOwner("signOutOpenAi", openAi.signOut),
      });
    }),
  );
