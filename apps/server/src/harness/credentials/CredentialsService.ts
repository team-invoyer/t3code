/**
 * Harness 1Password bridge (design U22 v2). The first fill after start, expiry or Lock loads the
 * whole `Harness` vault through `op` (one Touch ID) into memory for 24 h; later fills match the
 * page's origin against the cached items and hand the values to the Chrome extension. Callers
 * get status words and item titles only, never a value.
 */
import type { CredentialsStatus } from "@t3tools/contracts/credentialVault";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../../processRunner.ts";
import * as ExtensionBridge from "./extensionBridge.ts";
import { matchesOrigin, siteOrigin } from "./match.ts";
import { OpFailure, loadVault, signOut, type LoadedItem, type OpConfig } from "./op.ts";
import { scrub } from "./redact.ts";
import { parseTotp, totpCode } from "./totp.ts";

export type FillStatus =
  | "filled"
  | "no_match"
  | "ambiguous"
  | "origin_mismatch"
  | "field_not_found"
  | "op_unavailable"
  | "touch_id_refused"
  | "extension_unavailable"
  | "op_error";

export interface FillInput {
  readonly tabId: number;
  readonly siteUrl: string;
  readonly itemHint?: string | undefined;
}

export interface FillResult {
  readonly status: FillStatus;
  readonly itemTitle?: string;
  /** Titles only, on `ambiguous`. */
  readonly candidates?: ReadonlyArray<string>;
  readonly filledFields?: ReadonlyArray<ExtensionBridge.FieldKind>;
}

export type CredentialsConfig = OpConfig;

const CACHE_TTL = Duration.hours(24);
// A miss on a cache loaded longer ago than this reloads once: the item may be new in the vault.
const RELOAD_ON_MISS_AFTER = Duration.minutes(5);

interface Cache {
  readonly items: ReadonlyArray<LoadedItem>;
  readonly loadedAt: number;
  /** The `op` binary and vault the items came from; a change in settings wipes them. */
  readonly source: CredentialsConfig;
}

export class CredentialsService extends Context.Service<
  CredentialsService,
  {
    readonly fillSignIn: (input: FillInput) => Effect.Effect<FillResult>;
    readonly status: () => Effect.Effect<CredentialsStatus>;
    /** Wipes the cache; the next fill asks for Touch ID again. */
    readonly lock: () => Effect.Effect<CredentialsStatus>;
    /** Cuts every cached password and TOTP secret out of `text`. */
    readonly scrub: (text: string) => Effect.Effect<string>;
  }
>()("t3/harness/credentials/CredentialsService") {}

const secretsOf = (cache: Cache | null) =>
  (cache?.items ?? []).flatMap((item) =>
    [item.password, item.totpSecret].flatMap((value) =>
      value === null ? [] : [Redacted.value(value)],
    ),
  );

/** A plain config, or an effect read on every vault load (settings change without a restart). */
export const make = Effect.fn("CredentialsService.make")(function* (
  config: CredentialsConfig | Effect.Effect<CredentialsConfig>,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const bridge = yield* ExtensionBridge.ExtensionBridge;
  const state = yield* Ref.make<Cache | null>(null);
  // Lock bumps the generation, so a load that was already waiting on Touch ID is discarded.
  const generation = yield* Ref.make(0);
  const loading = yield* Semaphore.make(1);
  const expiry = yield* FiberHandle.make();
  const ttlMillis = Duration.toMillis(CACHE_TTL);

  const current = Effect.gen(function* () {
    const cache = yield* Ref.get(state);
    if (cache !== null && (yield* Clock.currentTimeMillis) - cache.loadedAt >= ttlMillis) {
      yield* Ref.set(state, null);
      return null;
    }
    return cache;
  });

  const wipe = Effect.gen(function* () {
    yield* Ref.update(generation, (n) => n + 1);
    yield* Ref.set(state, null);
    yield* FiberHandle.clear(expiry);
  });

  /** The cache, loaded through `op` unless it is younger than `maxAge`. One load at a time. */
  const ensureLoaded = (maxAge: Duration.Duration) =>
    Semaphore.withPermit(
      loading,
      Effect.gen(function* () {
        const opConfig = Effect.isEffect(config) ? yield* config : config;
        let cache = yield* current;
        if (
          cache !== null &&
          (cache.source.opPath !== opConfig.opPath || cache.source.vaultId !== opConfig.vaultId)
        ) {
          yield* wipe;
          cache = null;
        }
        const now = yield* Clock.currentTimeMillis;
        if (cache !== null && now - cache.loadedAt < Duration.toMillis(maxAge)) return cache;
        const startedAt = yield* Ref.get(generation);
        const items = yield* loadVault(opConfig).pipe(
          Effect.ensuring(signOut(opConfig)),
          Effect.provideService(ProcessRunner.ProcessRunner, runner),
        );
        const loaded = { items, loadedAt: yield* Clock.currentTimeMillis, source: opConfig };
        if ((yield* Ref.get(generation)) !== startedAt) {
          return yield* new OpFailure({ status: "touch_id_refused", stage: "get", code: null });
        }
        yield* Ref.set(state, loaded);
        yield* FiberHandle.run(expiry, Effect.sleep(CACHE_TTL).pipe(Effect.andThen(wipe)));
        return loaded;
      }),
    );

  const statusOf = (cache: Cache | null): CredentialsStatus => ({
    unlockedUntil:
      cache === null ? null : DateTime.formatIso(DateTime.makeUnsafe(cache.loadedAt + ttlMillis)),
  });

  const resolve = Effect.fn("CredentialsService.resolve")(function* (
    input: FillInput,
    origin: string,
  ) {
    let cache = yield* ensureLoaded(CACHE_TTL);
    const matching = (items: ReadonlyArray<LoadedItem>) =>
      items.filter((item) => item.urls.some((url) => matchesOrigin(url, origin)));
    let matches = matching(cache.items);
    const age = (yield* Clock.currentTimeMillis) - cache.loadedAt;
    if (matches.length === 0 && age >= Duration.toMillis(RELOAD_ON_MISS_AFTER)) {
      cache = yield* ensureLoaded(RELOAD_ON_MISS_AFTER);
      matches = matching(cache.items);
    }
    const hint = input.itemHint?.trim().toLowerCase() ?? "";
    const hinted =
      hint === "" ? matches : matches.filter((item) => item.title.toLowerCase().includes(hint));
    return { cache, matches: hinted.length > 0 ? hinted : matches };
  });

  const fillUnsafe = Effect.fn("CredentialsService.fill")(function* (
    input: FillInput,
  ): Effect.fn.Return<FillResult> {
    const origin = siteOrigin(input.siteUrl);
    if (origin === null) return { status: "no_match" } satisfies FillResult;
    if (!Number.isSafeInteger(input.tabId) || input.tabId < 0) {
      return { status: "origin_mismatch" } satisfies FillResult;
    }
    const resolved = yield* resolve(input, origin).pipe(
      Effect.catchTags({ OpFailure: (failure) => Effect.succeed(failure.status) }),
    );
    if (typeof resolved === "string") return { status: resolved } satisfies FillResult;
    const { matches } = resolved;
    if (matches.length === 0) return { status: "no_match" } satisfies FillResult;
    if (matches.length > 1) {
      return {
        status: "ambiguous",
        candidates: matches.map((item) => item.title),
      } satisfies FillResult;
    }
    const item = matches[0]!;
    const totp = item.totpSecret === null ? null : parseTotp(Redacted.value(item.totpSecret));
    const now = yield* Clock.currentTimeMillis;
    const fields = [
      ...(item.username === null ? [] : [{ kind: "username" as const, value: item.username }]),
      ...(item.password === null ? [] : [{ kind: "password" as const, value: item.password }]),
      ...(totp === null
        ? []
        : [{ kind: "otp" as const, value: Redacted.make(totpCode(totp, now)) }]),
    ];
    if (fields.length === 0) {
      return { status: "field_not_found", itemTitle: item.title } satisfies FillResult;
    }
    const reply = yield* bridge.send({ tabId: input.tabId, expectedOrigin: origin, fields });
    return reply.status === "filled"
      ? { status: "filled", itemTitle: item.title, filledFields: reply.filled }
      : { status: reply.status, itemTitle: item.title };
  });

  const fillSignIn = Effect.fn("CredentialsService.fillSignIn")(function* (input: FillInput) {
    const result = yield* fillUnsafe(input);
    const secrets = secretsOf(yield* Ref.get(state));
    const clean = (text: string) => scrub(text, secrets);
    const safe: FillResult = {
      status: result.status,
      ...(result.itemTitle === undefined ? {} : { itemTitle: clean(result.itemTitle) }),
      ...(result.candidates === undefined ? {} : { candidates: result.candidates.map(clean) }),
      ...(result.filledFields === undefined ? {} : { filledFields: result.filledFields }),
    };
    yield* Effect.logInfo("Resolver credentials fill").pipe(
      Effect.annotateLogs({
        status: safe.status,
        origin: clean(siteOrigin(input.siteUrl) ?? "invalid"),
        item: safe.itemTitle ?? "",
      }),
    );
    return safe;
  });

  return CredentialsService.of({
    fillSignIn,
    status: Effect.fn("CredentialsService.status")(function* () {
      return statusOf(yield* current);
    }),
    lock: Effect.fn("CredentialsService.lock")(function* () {
      yield* wipe;
      return statusOf(null);
    }),
    scrub: Effect.fn("CredentialsService.scrub")(function* (text: string) {
      return scrub(text, secretsOf(yield* Ref.get(state)));
    }),
  });
});

export const layer = (config: CredentialsConfig | Effect.Effect<CredentialsConfig>) =>
  Layer.effect(CredentialsService, make(config));
