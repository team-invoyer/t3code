import * as Context from "effect/Context";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../processRunner.ts";
import { helperRequirement, isTeamConfigured, type KeychainSigning } from "./keychainSigning.ts";

// Account tokens live only in the macOS login Keychain, one generic password per account.
// They never enter argv, logs or errors; `store` passes them on stdin to `security -i`.

const SECURITY = "/usr/bin/security";
const CODESIGN = "/usr/bin/codesign";
/** No lock: `security` reads and writes, and items trust it. */
export const UNLOCKED: { readonly command: string; readonly trustedApp: string | null } = {
  command: SECURITY,
  trustedApp: null,
};
const ACCOUNT = "harness";
// `security` exits 44 when the item does not exist.
const ITEM_NOT_FOUND = 44;
// The helper exits 51 when an item exists but is not locked to it (it never shows a dialog).
const NEEDS_DIALOG = 51;

const keychainService = (accountId: string) => `harness-account-${accountId}`;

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

/**
 * Which program reads and writes Harness items. Unlocked, it is `security` with no trust list,
 * so any process of the owner can read them. Locked, a signed Harness helper that speaks
 * `security`'s arguments does it, and each item trusts only that helper (`-T`, never `-A`).
 */
export const KeychainLock = Context.Reference<{
  readonly command: string;
  readonly trustedApp: string | null;
}>("t3/harness/accounts/keychain/KeychainLock", {
  defaultValue: () => UNLOCKED,
});

/**
 * The lock for `helper` when the owner's team is configured and the helper's signature meets
 * that team's requirement; null (and a log line) otherwise, which keeps the Keychain unlocked.
 */
export const resolveKeychainLock = Effect.fn("Keychain.resolveLock")(function* (
  helper: string,
  signing: KeychainSigning,
) {
  if (!isTeamConfigured(signing)) {
    yield* Effect.logInfo("Resolver Keychain lock is off: no signing team is configured");
    return null;
  }
  const runner = yield* ProcessRunner.ProcessRunner;
  const check = yield* runner
    .run({
      command: CODESIGN,
      args: ["--verify", "--strict", `-R=${helperRequirement(signing)}`, helper],
      timeout: "10 seconds",
    })
    .pipe(Effect.option);
  if (check._tag === "Some" && check.value.code === 0) {
    return { command: helper, trustedApp: helper };
  }
  yield* Effect.logWarning("Resolver Keychain lock is off: the helper is missing or not signed", {
    helper,
  });
  return null;
});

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
  const lock = yield* KeychainLock;
  return yield* runner
    .run({
      command: lock.command,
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
  const { trustedApp } = yield* KeychainLock;
  // An update keeps the old item's access list, so a locked item is written anew.
  if (trustedApp !== null) yield* deleteToken(accountId);
  const line = [
    "add-generic-password",
    ...(trustedApp === null ? ["-U"] : []),
    "-s",
    quote(keychainService(accountId)),
    "-a",
    quote(ACCOUNT),
    ...(trustedApp === null ? [] : ["-T", quote(trustedApp)]),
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

export type RelockOutcome = "locked" | "alreadyLocked" | "absent" | "failed";

/**
 * Moves each item under the lock: read and delete with `security` (the old item trusts it), then
 * write through the helper. Idempotent: an item the helper already reads, or none, is left
 * alone. A failed write puts the old item back. Without a lock it does nothing.
 */
export const relockItems = Effect.fn("Keychain.relockItems")(function* (
  accountIds: ReadonlyArray<string>,
) {
  const outcome: Record<string, RelockOutcome> = {};
  if ((yield* KeychainLock).trustedApp === null) return outcome;
  const unlocked = Effect.provideService(KeychainLock, UNLOCKED);
  for (const accountId of accountIds) {
    const probe = yield* Effect.result(loadToken(accountId));
    if (probe._tag === "Success") {
      outcome[accountId] = probe.success === null ? "absent" : "alreadyLocked";
      continue;
    }
    if (probe.failure.code !== NEEDS_DIALOG) {
      outcome[accountId] = "failed";
      continue;
    }
    const old = yield* Effect.result(loadToken(accountId).pipe(unlocked));
    if (old._tag === "Failure" || old.success === null) {
      outcome[accountId] = old._tag === "Failure" ? "failed" : "absent";
      continue;
    }
    const token = old.success;
    const moved = yield* Effect.result(
      deleteToken(accountId).pipe(unlocked, Effect.andThen(storeToken(accountId, token))),
    );
    if (moved._tag === "Success") {
      outcome[accountId] = "locked";
      continue;
    }
    outcome[accountId] = "failed";
    yield* storeToken(accountId, token).pipe(
      unlocked,
      Effect.catch((cause) =>
        Effect.logError("Resolver Keychain item lost during relock", { accountId, cause }),
      ),
    );
  }
  return outcome;
});

export type UnlockOutcome = "unlocked" | "alreadyUnlocked" | "absent" | "failed";

/**
 * The relock's rollback: reads each item through the helper and writes it back with `security`,
 * which then trusts it again. Idempotent: an item the helper cannot read was never locked to it
 * (or is already back). A failed write puts the locked item back. Needs the lock (the helper).
 */
export const unlockItems = Effect.fn("Keychain.unlockItems")(function* (
  accountIds: ReadonlyArray<string>,
) {
  const outcome: Record<string, UnlockOutcome> = {};
  if ((yield* KeychainLock).trustedApp === null) return outcome;
  const unlocked = Effect.provideService(KeychainLock, UNLOCKED);
  for (const accountId of accountIds) {
    const locked = yield* Effect.result(loadToken(accountId));
    if (locked._tag === "Failure") {
      outcome[accountId] = locked.failure.code === NEEDS_DIALOG ? "alreadyUnlocked" : "failed";
      continue;
    }
    if (locked.success === null) {
      outcome[accountId] = "absent";
      continue;
    }
    const token = locked.success;
    const moved = yield* Effect.result(
      deleteToken(accountId).pipe(Effect.andThen(storeToken(accountId, token).pipe(unlocked))),
    );
    outcome[accountId] = moved._tag === "Success" ? "unlocked" : "failed";
    if (moved._tag === "Failure") {
      yield* storeToken(accountId, token).pipe(
        Effect.catch((cause) =>
          Effect.logError("Resolver Keychain item lost during unlock", { accountId, cause }),
        ),
      );
    }
  }
  return outcome;
});

/**
 * The owner's request files, `keychain-relock` or `keychain-unlock`. Both at once is refused:
 * the owner's intent is unclear, so nothing moves.
 */
export const runKeychainRequest = Effect.fn("Keychain.runRequest")(function* (
  requested: { readonly relock: boolean; readonly unlock: boolean },
  accountIds: ReadonlyArray<string>,
) {
  if (requested.relock && requested.unlock) {
    yield* Effect.logError(
      "Resolver Keychain: both relock and unlock were requested; doing neither",
    );
    return { action: "refused" as const, outcome: {} };
  }
  if (requested.relock)
    return { action: "relock" as const, outcome: yield* relockItems(accountIds) };
  if (requested.unlock)
    return { action: "unlock" as const, outcome: yield* unlockItems(accountIds) };
  return { action: "none" as const, outcome: {} };
});

// Ledgers (the gate's marks, the scheduled seals) sign every entry with a Keychain HMAC key, bound
// to the ledger's item and the entry's key. An entry whose tag is missing or wrong was not written
// by the server: it is dropped and logged, never trusted.

export const LEDGER_KEY_ITEM = "ledger-hmac";
const Json = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeEffect(Json);
const encodeJson = Schema.encodeEffect(Json);
const StoredEntry = Schema.Struct({ value: Schema.Unknown, mac: Schema.String });
const isStoredEntry = Schema.is(StoredEntry);

/** Signed ledger items for a layer: the key is read once, the runner is the layer's. */
export const makeSignedLedgers = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const mac = yield* Mac.Mac;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* KeychainLock;
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provideService(KeychainLock, lock),
    );

  /** The HMAC key, made on first use. A lost key only drops entries, so it fails closed. */
  const loadKey = Effect.gen(function* () {
    let hex = yield* loadToken(LEDGER_KEY_ITEM);
    if (hex === null) {
      yield* storeToken(LEDGER_KEY_ITEM, Hex.encode(yield* random.randomBytes(32)));
      // Two first uses at once: the key Keychain kept is the one later reads verify with.
      hex = yield* loadToken(LEDGER_KEY_ITEM);
    }
    if (hex === null) {
      return yield* new KeychainError({
        operation: "load",
        accountId: LEDGER_KEY_ITEM,
        code: null,
      });
    }
    return yield* Mac.key(Mac.hmacSha256, new TextEncoder().encode(hex));
  }).pipe(provide);
  let cachedKey: Mac.Key | undefined;
  const ledgerKey = Effect.suspend(() =>
    cachedKey !== undefined
      ? Effect.succeed(cachedKey)
      : loadKey.pipe(
          Effect.tap((key) =>
            Effect.sync(() => {
              cachedKey = key;
            }),
          ),
        ),
  );
  // The tag binds the entry to its ledger item and its key, so no entry moves between them.
  const signed = (item: string, name: string, value: unknown) =>
    encodeJson([item, name, value]).pipe(Effect.map((text) => new TextEncoder().encode(text)));

  return {
    /** The entries whose tags hold, still encoded; an absent item is empty. */
    read: Effect.fn("Keychain.readSignedLedger")(function* (item: string) {
      const text = yield* loadToken(item).pipe(provide);
      const entries: Record<string, unknown> = {};
      if (text === null) return entries;
      const key = yield* ledgerKey;
      const stored = yield* decodeJson(text).pipe(Effect.orElseSucceed(() => null));
      const dropped: Array<string> = [];
      if (typeof stored !== "object" || stored === null || Array.isArray(stored)) {
        dropped.push("*");
      } else {
        for (const [name, entry] of Object.entries(stored)) {
          const tag = isStoredEntry(entry) ? Hex.decode(entry.mac) : null;
          const holds =
            tag !== null && Result.isSuccess(tag)
              ? yield* signed(item, name, entry.value).pipe(
                  Effect.flatMap((data) => mac.verify(key, tag.success, data)),
                  Effect.orElseSucceed(() => false),
                )
              : false;
          if (holds) entries[name] = entry.value;
          else dropped.push(name);
        }
      }
      if (dropped.length > 0) {
        yield* Effect.logWarning(
          "Resolver ledger entries failed their signature and were dropped",
          {
            item,
            dropped,
          },
        );
      }
      return entries;
    }),
    write: Effect.fn("Keychain.writeSignedLedger")(function* (
      item: string,
      entries: Record<string, unknown>,
    ) {
      const key = yield* ledgerKey;
      const out: Record<string, typeof StoredEntry.Type> = {};
      for (const [name, value] of Object.entries(entries)) {
        const tag = yield* mac.sign(key, yield* signed(item, name, value));
        out[name] = { value, mac: Hex.encode(tag) };
      }
      yield* storeToken(item, yield* encodeJson(out)).pipe(provide);
    }),
    remove: (item: string) => deleteToken(item).pipe(provide),
  };
});
