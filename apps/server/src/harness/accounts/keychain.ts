import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../processRunner.ts";

// Account tokens live only in the macOS login Keychain, one generic password per account.
// They never enter argv, logs or errors; `store` passes them on stdin to `security -i`.

const SECURITY = "/usr/bin/security";
const ACCOUNT = "harness";
// `security` exits 44 when the item does not exist.
const ITEM_NOT_FOUND = 44;

export const keychainService = (accountId: string) => `harness-account-${accountId}`;

export class KeychainError extends Schema.TaggedError<KeychainError>()("KeychainError", {
  operation: Schema.Literals(["load", "store", "delete"]),
  accountId: Schema.String,
  code: Schema.NullOr(Schema.Number),
  // ProcessRunner errors name the command and argument count, never the arguments or stdin.
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Keychain ${this.operation} for account ${this.accountId} failed (exit ${this.code ?? "none"}).`;
  }
}

const quote = (value: string) => `"${value.replace(/(["\\])/g, "\\$1")}"`;

const isSafeId = (accountId: string) => /^[A-Za-z0-9_-]+$/.test(accountId);

const run = Effect.fn("Keychain.run")(function* (
  operation: KeychainError["operation"],
  accountId: string,
  args: ReadonlyArray<string>,
  stdin?: string,
) {
  if (!isSafeId(accountId)) {
    return yield* new KeychainError({ operation, accountId: "<invalid>", code: null });
  }
  const runner = yield* ProcessRunner.ProcessRunner;
  return yield* runner
    .run({
      command: SECURITY,
      args,
      timeout: "10 seconds",
      ...(stdin === undefined ? {} : { stdin }),
    })
    .pipe(
      Effect.mapError((cause) => new KeychainError({ operation, accountId, code: null, cause })),
    );
});

/** The account's token, or null when Keychain has none. */
export const loadToken = Effect.fn("Keychain.loadToken")(function* (accountId: string) {
  const result = yield* run("load", accountId, [
    "find-generic-password",
    "-s",
    keychainService(accountId),
    "-a",
    ACCOUNT,
    "-w",
  ]);
  if (result.code === ITEM_NOT_FOUND) return null;
  if (result.code !== 0) {
    return yield* new KeychainError({ operation: "load", accountId, code: result.code });
  }
  const token = result.stdout.replace(/\r?\n$/, "");
  return token.trim() === "" ? null : token;
});

export const storeToken = Effect.fn("Keychain.storeToken")(function* (
  accountId: string,
  token: string,
) {
  // `security -i` reads one command per line, so a token with a line break cannot be stored whole.
  if (token.trim() === "" || /[\r\n]/.test(token)) {
    return yield* new KeychainError({ operation: "store", accountId, code: null });
  }
  const line = [
    "add-generic-password",
    "-U",
    "-s",
    quote(keychainService(accountId)),
    "-a",
    quote(ACCOUNT),
    "-w",
    quote(token),
  ].join(" ");
  const result = yield* run("store", accountId, ["-i"], `${line}\n`);
  // `security -i` can end with 0 after a failed command, so the stored item is read back.
  if (result.code !== 0 || (yield* loadToken(accountId)) !== token) {
    return yield* new KeychainError({ operation: "store", accountId, code: result.code });
  }
});

export const deleteToken = Effect.fn("Keychain.deleteToken")(function* (accountId: string) {
  const result = yield* run("delete", accountId, [
    "delete-generic-password",
    "-s",
    keychainService(accountId),
    "-a",
    ACCOUNT,
  ]);
  if (result.code !== 0 && result.code !== ITEM_NOT_FOUND) {
    return yield* new KeychainError({ operation: "delete", accountId, code: result.code });
  }
});
