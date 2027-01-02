import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError, type ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeClaudeAuth } from "../../provider/ClaudeAuth.ts";
import { probeClaudeCapabilities } from "../../provider/ClaudeProvider.ts";
import { mergeClaudeProcessEnvironment } from "../../provider/Drivers/ClaudeHome.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import {
  AccountChangeRefused,
  AccountRouter,
  type AccountStoreError,
  MAIN_ACCOUNT_ID,
} from "./AccountRouter.ts";
import {
  ensureLinkedHome,
  linkedHomeDir,
  loginId,
  loginSlug,
  readSettledIdentity,
  SHARED_FOLDERS,
  slugOfLogin,
} from "./linkedHome.ts";
import { EMPTY_METER } from "./meter.ts";
import { type Account, isConfirmed, isLogin } from "./router.ts";
import { buildAccountEnvironment } from "./sharedHome.ts";

// Extra Claude accounts with a Chrome of their own. Claude Code signs each one in, in its own
// folder; Resolver runs the unmodified `claude auth login`, passes the one-time code on and never
// sees the sign-in. No span or log here may carry an input of `complete`: it holds that code.

export type LoginError = AccountChangeRefused | AccountStoreError | ProviderSetupError;

/** The device that started a sign-in; only it sees the link and may finish or cancel it. */
interface FlowOwner {
  readonly accountId: string;
  readonly ownerSessionId: string;
}

export class AccountLogins extends Context.Service<
  AccountLogins,
  {
    /** Nothing runs on it until the owner signed it in and confirmed who it is. */
    readonly add: (input: {
      readonly label: string;
      readonly reservedFor: string | null;
    }) => Effect.Effect<Account, LoginError>;
    /** Stops the chats on the login, then starts Claude Code's sign-in in its folder. */
    readonly start: (
      input: FlowOwner & { readonly callbackMode: "server" | "client" },
    ) => Effect.Effect<ProviderAuthState, LoginError>;
    readonly complete: (
      input: FlowOwner & { readonly flowId: string; readonly callbackUrl: string },
    ) => Effect.Effect<ProviderAuthState, LoginError>;
    readonly cancel: (
      input: FlowOwner & { readonly flowId: string },
    ) => Effect.Effect<ProviderAuthState, LoginError>;
    readonly watch: (input: FlowOwner) => Stream.Stream<ProviderAuthState, LoginError>;
    /** The account it must stay signed in as; `email` is who the owner saw signed in. */
    readonly confirm: (input: {
      readonly accountId: string;
      readonly email: string;
    }) => Effect.Effect<Account, LoginError>;
    /** Refused while a chat runs on it. An interrupted removal can be repeated. */
    readonly remove: (accountId: string) => Effect.Effect<void, LoginError>;
  }
>()("t3/harness/accounts/AccountLogins") {}

const CLAUDE_INSTANCE = ProviderInstanceId.make("claudeAgent");
const TICKET_PREFIX = /^[A-Z]{2,10}$/;
const STATUS_TIMEOUT = "30 seconds";
/** Claude Code writes its Chrome host file for each of these, whichever are installed. */
const BROWSERS = [
  "Google/Chrome",
  "BraveSoftware/Brave-Browser",
  "Arc/User Data",
  "Microsoft Edge",
  "Chromium",
  "Vivaldi",
  "com.operasoftware.Opera",
];
const HOST_FILE = "NativeMessagingHosts/com.anthropic.claude_code_browser_extension.json";

const decodeClaudeSettings = Schema.decodeUnknownEffect(ClaudeSettings);
const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ loggedIn: Schema.Boolean, authMethod: Schema.optional(Schema.String) }),
  ),
);
const HostFile = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeHostFile = Schema.decodeUnknownOption(HostFile);
const encodeHostFile = Schema.encodeEffect(HostFile);

const refuse = (detail: string) => Effect.fail(new AccountChangeRefused({ detail }));

const make = Effect.gen(function* () {
  const router = yield* AccountRouter;
  const engine = yield* HarnessEngine;
  const settings = yield* ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const home = yield* HostProcess.HomeDirectory;
  const hostEnvironment = yield* HostProcess.Environment;
  const services = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
    | SecureRandom.SecureRandom
  >();
  const scope = yield* Scope.Scope;
  /** One change to the set of logins at a time: names, confirmed accounts and removals. */
  const lock = yield* Semaphore.make(1);
  /** Each login's sign-in, built at its first use and closed with the login. */
  const signIns = new Map<
    string,
    { readonly controller: ProviderAuthController; readonly scope: Scope.Closeable }
  >();
  const building = yield* Semaphore.make(1);

  const folderOf = (accountId: string) => linkedHomeDir(home, slugOfLogin(accountId));

  const loginOf = Effect.fnUntraced(function* (accountId: string) {
    const login = (yield* router.list()).find((account) => account.id === accountId);
    return login !== undefined && isLogin(login)
      ? login
      : yield* refuse("That is not an extra login, or it is gone.");
  });

  /** `claude` and the environment it runs in for Main or a login: its folder, and no token. */
  const claudeFor = Effect.fnUntraced(function* (login: Account) {
    const configDir = isLogin(login) ? folderOf(login.id) : null;
    // Without the folder the CLI would make one that shares none of the owner's rules.
    if (
      configDir !== null &&
      !(yield* fileSystem.exists(configDir).pipe(Effect.orElseSucceed(() => false)))
    ) {
      return yield* refuse(
        `The folder of the ${login.label} login is gone. Remove it and add it again.`,
      );
    }
    const failed = () =>
      new AccountChangeRefused({
        detail: "Resolver could not read its Claude settings. Try again.",
      });
    const { providerInstances } = yield* settings.getSettings.pipe(Effect.mapError(failed));
    const instance = providerInstances[CLAUDE_INSTANCE];
    const config = yield* decodeClaudeSettings(instance?.config ?? {}).pipe(
      Effect.mapError(failed),
    );
    const base = yield* mergeClaudeProcessEnvironment(
      config,
      instance?.environment,
      hostEnvironment,
    ).pipe(Effect.provide(services));
    const environment = yield* buildAccountEnvironment({ token: null, base, configDir }).pipe(
      Effect.mapError(failed),
    );
    return { binaryPath: config.binaryPath, environment };
  });

  /** What Claude Code says of the login; null when it says nothing. */
  const statusOf = Effect.fnUntraced(function* (login: Account) {
    const { binaryPath, environment } = yield* claudeFor(login);
    // Not through ProcessRunner: it adds the server's own environment, and with it Main's token.
    const stdout = yield* Effect.gen(function* () {
      const command = yield* resolveSpawnCommand(binaryPath, ["auth", "status", "--json"], {
        env: environment,
      });
      const child = yield* spawner.spawn(
        ChildProcess.make(command.command, command.args, {
          env: environment,
          extendEnv: false,
          shell: command.shell,
          cwd: home,
          forceKillAfter: "3 seconds",
        }),
      );
      const [output] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: 64 * 1024 }),
          Stream.runDrain(child.stderr),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return output.text;
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(STATUS_TIMEOUT),
      Effect.map(Option.getOrElse(() => "")),
      Effect.orElseSucceed(() => ""),
      Effect.provide(services),
    );
    return Option.getOrNull(decodeStatus(stdout));
  });

  /** The account's limits as Claude Code tells them; null when it does not, or for somebody else. */
  const limitsOf = Effect.fnUntraced(
    function* (account: Account) {
      const { binaryPath, environment } = yield* claudeFor(account);
      // The binary alone: the other settings can name another folder or token.
      const own = yield* decodeClaudeSettings({ binaryPath });
      const { email, usage } = yield* probeClaudeCapabilities(
        own,
        environment,
        home,
        "usageOnly",
        true,
      );
      const confirmed = account.identity?.email?.trim().toLowerCase();
      if (isLogin(account) && email?.trim().toLowerCase() !== confirmed) return null;
      return (usage?.rate_limits_available && usage.rate_limits) || null;
    },
    Effect.provide(services),
    Effect.orElseSucceed(() => null),
  );
  yield* router.readLimitsWith(limitsOf);

  const stopChats = Effect.fnUntraced(function* (accountId: string) {
    for (const threadId of yield* router.chatsOf(accountId)) {
      yield* engine.closeSession({ threadId, force: true });
    }
  });

  /** After a sign-in that ended anyhow, or a sign-out: may its chats go on? */
  const settleSignIn = Effect.fnUntraced(function* (accountId: string) {
    const login = yield* loginOf(accountId);
    yield* (yield* router.checkLogin(accountId)) && (yield* statusOf(login))?.loggedIn === true
      ? router.markSignedIn(accountId)
      : router.markNeedsSignIn(accountId);
  });
  const quietly = <E>(what: string, effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.catchCause((cause) => Effect.logWarning(`Extra Claude login: ${what} failed`, cause)),
    );

  const signInOf = Effect.fnUntraced(function* (login: Account) {
    return yield* building.withPermits(1)(
      Effect.gen(function* () {
        const known = signIns.get(login.id);
        if (known !== undefined) return known.controller;
        const claude = yield* claudeFor(login);
        const own = yield* Scope.fork(scope);
        const controller = yield* makeClaudeAuth({
          instanceId: ProviderInstanceId.make(login.id),
          credentialKey: folderOf(login.id),
          ...claude,
          onChanged: quietly("checking who it is signed in as", settleSignIn(login.id)),
        }).pipe(Scope.provide(own), Effect.provide(services));
        signIns.set(login.id, { controller, scope: own });
        return controller;
      }),
    );
  });

  const removing = new Set<string>();
  const isSigningIn = (accountId: string) =>
    signIns.get(accountId)?.controller.isChangingCredentials ?? Effect.succeed(false);
  // Until Claude Code is done nobody knows who the login will be, so no chat may start on it. Asked
  // each time and not stored: nothing can clear it too early, and a restart leaves nothing behind.
  yield* router.refuseWhile((accountId) =>
    removing.has(accountId) ? Effect.succeed(true) : isSigningIn(accountId),
  );
  const notSigningIn = Effect.fnUntraced(function* (accountId: string) {
    if (yield* isSigningIn(accountId)) return yield* refuse("Finish or cancel the sign-in first.");
  });

  /** One at a time, and to its end, also when the page that asked is closed meanwhile. */
  const oneAtATime = <A, E>(change: Effect.Effect<A, E>) =>
    lock.withPermits(1)(change).pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join));

  const add = Effect.fn("AccountLogins.add")(function* (input: {
    readonly label: string;
    readonly reservedFor: string | null;
  }) {
    const label = input.label.trim();
    const slug = loginSlug(label);
    if (slug === null) return yield* refuse("Use letters, numbers and dashes in the name.");
    const reservedFor = input.reservedFor?.trim().toUpperCase() || null;
    if (reservedFor !== null && !TICKET_PREFIX.test(reservedFor)) {
      return yield* refuse("A ticket prefix has 2 to 10 letters.");
    }
    const id = loginId(slug);
    if ((yield* router.list()).some((account) => account.id === id)) {
      return yield* refuse("There is already a login with this name.");
    }
    yield* ensureLinkedHome({ home, slug }).pipe(
      Effect.provide(services),
      Effect.mapError(
        (error) =>
          new AccountChangeRefused({
            detail:
              error._tag === "LinkedHomeBroken"
                ? `The login's folder cannot share your ${error.entry}. Nothing was added.`
                : "The login's folder could not be made. Nothing was added.",
          }),
      ),
    );
    const login: Account = {
      id,
      label,
      kind: "signedIn",
      reservedFor,
      identity: null,
      meter: { ...EMPTY_METER, status: "needsSignIn" },
    };
    yield* router.saveLogin(login);
    return login;
  }, lock.withPermits(1));

  const start: AccountLogins["Service"]["start"] = Effect.fn("AccountLogins.start")(function* ({
    accountId,
    ownerSessionId,
    callbackMode,
  }) {
    const login = yield* loginOf(accountId);
    yield* ensureLinkedHome({ home, slug: slugOfLogin(accountId) }).pipe(
      Effect.provide(services),
      Effect.mapError(
        (error) =>
          new AccountChangeRefused({
            detail:
              error._tag === "LinkedHomeBroken"
                ? `The ${login.label} login no longer shares your rules (${error.entry}). Remove it and add it again.`
                : `The ${login.label} login's folder could not be checked. Try again.`,
          }),
      ),
    );
    const controller = yield* signInOf(login);
    // Runs once the sign-in counts as begun, so that no chat can start behind it.
    const makeRoom = stopChats(accountId).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderSetupError({
            instanceId: ProviderInstanceId.make(accountId),
            operation: "start",
            detail: "The chats on this account could not be stopped. Try again.",
            cause,
          }),
      ),
    );
    return yield* controller.start(ownerSessionId, makeRoom, "claudeai", undefined, callbackMode);
  }, oneAtATime);

  const confirm = Effect.fn("AccountLogins.confirm")(function* ({
    accountId,
    email: shown,
  }: {
    readonly accountId: string;
    readonly email: string;
  }) {
    const login = yield* loginOf(accountId);
    yield* notSigningIn(accountId);
    const status = yield* statusOf(login);
    if (status?.loggedIn !== true) {
      return yield* refuse(`The ${login.label} login is not signed in yet. Sign it in first.`);
    }
    if (status.authMethod !== "claude.ai") {
      return yield* refuse(
        `The ${login.label} login needs a Claude subscription, because an API key has no Chrome.`,
      );
    }
    const live = yield* readSettledIdentity(path.join(folderOf(accountId), ".claude.json")).pipe(
      Effect.provide(services),
    );
    if (live === null || !isConfirmed(live, live)) {
      return yield* refuse(
        `Claude Code does not say who the ${login.label} login is. Sign it in again.`,
      );
    }
    const email = live.email?.toLowerCase();
    if (email !== shown.trim().toLowerCase()) {
      return yield* refuse(
        `Now ${live.email} is signed in, not ${shown.trim()}. Check it and confirm again.`,
      );
    }
    const signedInAs = yield* router.signedInAs();
    const twin = (yield* router.list()).find(
      (account) =>
        account.id !== accountId &&
        (account.id === MAIN_ACCOUNT_ID || isLogin(account)) &&
        [signedInAs[account.id], account.identity?.email].some(
          (other) => other?.trim().toLowerCase() === email,
        ),
    );
    if (twin !== undefined) {
      return yield* refuse(
        `${live.email} is already attached as ${twin.label}. One Claude account can have one Chrome here.`,
      );
    }
    const same = isConfirmed(login.identity, live);
    // Somebody else, signed in without Resolver: the old account's chats would run on as this one.
    // Until it is stored no chat can start, because the folder's account is not the confirmed one.
    if (login.identity !== null && !same) {
      yield* stopChats(accountId).pipe(
        Effect.catchTags({
          HarnessEngineError: () =>
            refuse(`The chats on the ${login.label} login could not be stopped. Try again.`),
        }),
      );
    }
    const confirmed: Account = {
      ...login,
      identity: live,
      // Another account's windows say nothing about this one's.
      meter: {
        ...(same ? login.meter : EMPTY_METER),
        status: "usable",
      },
    };
    yield* router.saveLogin(confirmed);
    return confirmed;
  }, lock.withPermits(1));

  /** Chrome starts this file's program for every profile: it must not point into a gone folder. */
  const giveHostFilesBack = Effect.fnUntraced(function* (accountId: string) {
    const root = `${path.dirname(folderOf(accountId))}/`;
    for (const browser of BROWSERS) {
      const file = path.join(home, "Library", "Application Support", browser, HOST_FILE);
      const text = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
      const host = Option.getOrUndefined(decodeHostFile(text));
      if (typeof host?.path !== "string" || !host.path.startsWith(root)) continue;
      const own = path.join(home, ".claude", "chrome", "chrome-native-host");
      yield* fileSystem.writeFileString(file, yield* encodeHostFile({ ...host, path: own }));
    }
  });

  const unlink = Effect.fnUntraced(function* (files: ReadonlyArray<string>) {
    for (const file of files) {
      if (Option.isSome(yield* Effect.option(fileSystem.readLink(file)))) {
        yield* fileSystem.remove(file);
      }
    }
  });
  /** A folder that became a link belongs to somebody else: only the link goes, before all else. */
  const unlinkFolder = (accountId: string) =>
    unlink([path.dirname(folderOf(accountId)), folderOf(accountId)]);
  const deleteFolder = Effect.fnUntraced(function* (accountId: string) {
    const dir = folderOf(accountId);
    const root = path.dirname(dir);
    // One by one, so that nothing below can follow a link into ~/.claude.
    yield* unlink(["settings.json", ...SHARED_FOLDERS].map((entry) => path.join(dir, entry)));
    if (yield* fileSystem.exists(root)) yield* fileSystem.remove(root, { recursive: true });
  });

  // The login stays in the list to the end, so an interrupted removal is seen and can be repeated.
  const remove = Effect.fn("AccountLogins.remove")(
    function* (accountId: string) {
      const login = yield* loginOf(accountId);
      yield* notSigningIn(accountId);
      // Everything below would work on whatever the link points to.
      const logins = path.dirname(path.dirname(folderOf(accountId)));
      if (Option.isSome(yield* Effect.option(fileSystem.readLink(logins)))) {
        return yield* refuse(
          "The folder of your extra logins was replaced by a link. Nothing was removed.",
        );
      }
      removing.add(accountId);
      yield* Effect.addFinalizer(() => Effect.sync(() => removing.delete(accountId)));
      const closed = yield* Effect.forEach(yield* router.chatsOf(accountId), (threadId) =>
        engine.closeSession({ threadId, force: false }).pipe(Effect.orElseSucceed(() => false)),
      );
      if (closed.includes(false)) {
        return yield* refuse(`Chats still run on the ${login.label} login. Stop them first.`);
      }
      // Claude Code finds the sign-in by the folder's path, so a lost folder is made again first.
      const signedOut = yield* unlinkFolder(accountId).pipe(
        Effect.andThen(Effect.ignore(ensureLinkedHome({ home, slug: slugOfLogin(accountId) }))),
        Effect.provide(services),
        Effect.andThen(signInOf(login)),
        Effect.flatMap((controller) => controller.logout(Effect.void)),
        Effect.as(true),
        // Signing out fails too when nobody was signed in; only a clear "signed out" counts.
        Effect.catch(() => Effect.map(statusOf(login), (status) => status?.loggedIn === false)),
        Effect.orElseSucceed(() => false),
      );
      if (!signedOut) {
        return yield* refuse(
          `The ${login.label} login could not be signed out. Nothing was removed.`,
        );
      }
      yield* Effect.andThen(giveHostFilesBack(accountId), deleteFolder(accountId)).pipe(
        // The kind only: the error itself names the folder's path.
        Effect.tapError((error) =>
          Effect.logWarning("Extra Claude login: its folder could not be removed", {
            error: error._tag === "PlatformError" ? error.reason._tag : error._tag,
          }),
        ),
        Effect.mapError(
          () =>
            new AccountChangeRefused({
              detail: `The ${login.label} login is signed out, but its folder could not be removed. Try again.`,
            }),
        ),
      );
      yield* router.dropLogin(accountId);
      const signIn = signIns.get(accountId);
      signIns.delete(accountId);
      if (signIn !== undefined) yield* Scope.close(signIn.scope, Exit.void);
    },
    Effect.scoped,
    oneAtATime,
  );

  // Main's come with the provider check every start makes.
  yield* router.list().pipe(
    Effect.flatMap((accounts) =>
      Effect.forEach(accounts.filter(isLogin), (login) => router.askLimits(login.id), {
        concurrency: "unbounded",
        discard: true,
      }),
    ),
    (reading) => quietly("reading the limits at the start", reading),
    Effect.forkIn(scope),
  );

  return AccountLogins.of({
    add,
    start,
    complete: Effect.fn("AccountLogins.complete")(function* (input) {
      const controller = yield* signInOf(yield* loginOf(input.accountId));
      return yield* controller.complete(input.ownerSessionId, {
        flowId: input.flowId,
        callbackUrl: input.callbackUrl,
      });
    }),
    cancel: Effect.fn("AccountLogins.cancel")(function* (input) {
      const controller = yield* signInOf(yield* loginOf(input.accountId));
      return yield* controller.cancel(input.ownerSessionId, input.flowId);
    }),
    watch: (input) =>
      Stream.unwrap(
        loginOf(input.accountId).pipe(
          Effect.flatMap(signInOf),
          Effect.map((controller) => controller.subscribe(input.ownerSessionId)),
        ),
      ),
    confirm,
    remove,
  });
});

export const layer = Layer.effect(AccountLogins, make);
