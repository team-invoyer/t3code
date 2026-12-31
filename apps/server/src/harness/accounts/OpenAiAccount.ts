import type { HarnessOpenAiAccount, HarnessOpenAiWindow } from "@t3tools/contracts/harnessAccounts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError, type ProviderAuthState } from "@t3tools/contracts/providerSetup";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as CodexErrors from "effect-codex-app-server/errors";

import { makeCodexCliAuth } from "../../provider/CodexCliAuth.ts";
import { codexAccountAuthLabel, withCodexAppServerClient } from "../../provider/CodexProvider.ts";
import { codexRateLimitsToLimits } from "../../provider/codexUsageLimits.ts";
import { runFolder } from "../runFolder.ts";

// The owner's OpenAI account, for the security review of pull requests and nothing else. It is
// Codex's own sign-in: Resolver starts Codex to ask, sign in or sign out, and never opens the file
// Codex keeps it in. It is no provider and no Claude account, so no chat can be started on it.

export class OpenAiAccount extends Context.Service<
  OpenAiAccount,
  {
    readonly read: Effect.Effect<HarnessOpenAiAccount, ProviderSetupError>;
    /** Codex's sign-in with ChatGPT; an API key would cost extra for each review. */
    readonly start: (input: {
      readonly ownerSessionId: string;
      readonly callbackMode: "server" | "client";
    }) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
    readonly cancel: (input: {
      readonly ownerSessionId: string;
      readonly flowId: string;
    }) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
    /** Only the device that started a sign-in sees its link. */
    readonly watch: (ownerSessionId: string) => Stream.Stream<ProviderAuthState>;
    /** For every program on this computer that uses Codex. */
    readonly signOut: Effect.Effect<void, ProviderSetupError>;
  }
>()("t3/harness/accounts/OpenAiAccount") {}

/** For Codex's sign-in state only: no provider has this name, so nothing can be sent to it. */
const INSTANCE = ProviderInstanceId.make("openai-security");
const READ_AGAIN_AFTER_MS = 60_000;
const ANSWER_TIMEOUT = "20 seconds";
// The plugins of a home that nobody works in are only downloads.
const READING_SETTINGS = "[features]\nplugins = false\n";

const isNotInstalled = Schema.is(CodexErrors.CodexAppServerSpawnError);
const NOBODY = { email: null, plan: null, windows: null };

/** A monthly plan with a monthly cap has two limits of one kind: the fuller one decides. */
function fullestOfEachKind(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): Array<HarnessOpenAiWindow> {
  const fullest = new Map<HarnessOpenAiWindow["kind"], HarnessOpenAiWindow>();
  for (const { kind, usedPercent, resetsAt } of windows) {
    const utilization = usedPercent / 100;
    // "other" is for other providers.
    if (kind === "other" || (fullest.get(kind)?.utilization ?? -1) >= utilization) continue;
    fullest.set(kind, {
      kind,
      utilization,
      resetsAt: resetsAt === undefined ? null : Date.parse(resetsAt) / 1000,
    });
  }
  return [...fullest.values()];
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >();
  const scope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);
  let known: { readonly at: number; readonly account: HarnessOpenAiAccount } | null = null;

  const folder = yield* runFolder;
  const codexHome =
    hostEnvironment.CODEX_HOME?.trim() || path.join(yield* HostProcess.HomeDirectory, ".codex");
  const environment = {
    ...hostEnvironment,
    // Codex would take these for its sign-in.
    OPENAI_API_KEY: undefined,
    CODEX_API_KEY: undefined,
    CODEX_ACCESS_TOKEN: undefined,
  };

  /**
   * An empty home for the time of one question, with a link to the sign-in that only Codex follows:
   * the owner's own home holds their private rules. The review calls Codex the same way, so what is
   * read here is what a review will find. It is made where no agent's command writes: Codex runs
   * what its settings say.
   */
  const emptyHome = Effect.gen(function* () {
    yield* fileSystem.makeDirectory(folder, { recursive: true, mode: 0o700 });
    const home = yield* fileSystem.makeTempDirectoryScoped({ directory: folder, prefix: "codex-" });
    yield* fileSystem.writeFileString(path.join(home, "config.toml"), READING_SETTINGS);
    const signIn = path.join(codexHome, "auth.json");
    if (yield* fileSystem.exists(signIn)) {
      yield* fileSystem.symlink(signIn, path.join(home, "auth.json"));
    }
    return home;
  });

  const ask = Effect.gen(function* () {
    const home = yield* emptyHome;
    const { client } = yield* withCodexAppServerClient({
      binaryPath: "codex",
      homePath: home,
      cwd: home,
      environment,
    });
    const { account } = yield* client.request("account/read", {});
    if (!account) return { state: "signedOut" as const, ...NOBODY };
    if (account.type !== "chatgpt") return { state: "otherSignIn" as const, ...NOBODY };
    const limits = yield* client
      .request("account/rateLimits/read", null)
      .pipe(Effect.orElseSucceed(() => null));
    return {
      state: "signedIn" as const,
      email: account.email,
      plan:
        codexAccountAuthLabel(account, limits?.rateLimits.planType)?.replace(
          / Subscription$/,
          "",
        ) ?? null,
      windows:
        limits === null
          ? null
          : fullestOfEachKind(
              codexRateLimitsToLimits({
                snapshot: limits.rateLimits,
                rateLimitsByLimitId: limits.rateLimitsByLimitId,
                checkedAt: DateTime.formatIso(yield* DateTime.now),
              }).windows,
            ),
    };
  }).pipe(
    Effect.scoped,
    Effect.catchIf(isNotInstalled, () =>
      Effect.succeed({ state: "notInstalled" as const, ...NOBODY }),
    ),
    Effect.timeout(ANSWER_TIMEOUT),
    Effect.mapError(
      (cause) =>
        new ProviderSetupError({
          instanceId: INSTANCE,
          operation: "read",
          detail: "Codex did not answer. Try again.",
          cause,
        }),
    ),
    Effect.provide(services),
  );

  const read = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (known !== null && now - known.at < READ_AGAIN_AFTER_MS) return known.account;
    const account = yield* ask;
    known = { at: now, account };
    return account;
  }).pipe(
    // To its end, also when the page that asked is closed meanwhile: another one may wait for it.
    lock.withPermits(1),
    Effect.forkIn(scope),
    Effect.flatMap(Fiber.join),
    Effect.withSpan("OpenAiAccount.read"),
  );

  const signIn = yield* makeCodexCliAuth({
    instanceId: INSTANCE,
    credentialKey: `codex:${codexHome}`,
    launch: { binaryPath: "codex", homePath: codexHome, environment },
    // Behind a reading that began before the change.
    onChanged: lock.withPermits(1)(Effect.sync(() => void (known = null))),
  });

  return OpenAiAccount.of({
    read,
    start: Effect.fn("OpenAiAccount.start")(function* ({ ownerSessionId, callbackMode }) {
      // Codex makes its default home itself, but refuses a named one that is missing.
      yield* fileSystem.makeDirectory(codexHome, { recursive: true }).pipe(Effect.ignore);
      return yield* signIn.start(ownerSessionId, undefined, "chatgpt", undefined, callbackMode);
    }),
    cancel: Effect.fn("OpenAiAccount.cancel")(({ ownerSessionId, flowId }) =>
      signIn.cancel(ownerSessionId, flowId),
    ),
    watch: (ownerSessionId) => signIn.subscribe(ownerSessionId),
    signOut: Effect.asVoid(signIn.logout(Effect.void)),
  });
});

export const layer = Layer.effect(OpenAiAccount, make);
