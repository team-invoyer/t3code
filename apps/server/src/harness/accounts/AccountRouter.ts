import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { WAITS_FOR_PROVIDER_CODE } from "@t3tools/shared/orchestrationV2ThreadError";

import * as Keychain from "./keychain.ts";
import {
  ensureLinkedHome,
  linkedHomeDir,
  ownerMcpServers,
  readLoginIdentity,
  readSettledIdentity,
  slugOfLogin,
} from "./linkedHome.ts";
import { writeAgentShell, type AgentShell, type LoginLaunch } from "./queryOptions.ts";
import {
  applyRateLimit,
  applyUsageSnapshot,
  currentMeter,
  EMPTY_METER,
  standing,
  type Meter,
  type UsageSnapshot,
} from "./meter.ts";
import {
  choose,
  eligible,
  type Choice,
  isConfirmed,
  isLogin,
  isUsableLogin,
  MAIN_ACCOUNT_ID,
  planTurnEnd,
  refusal,
  signedOutLogin,
  signedOutReason,
  stay,
  SWITCH_AT,
  type Account,
  type ChromeSeen,
  type Identity,
  type SessionNeeds,
  type TurnEndPlan,
} from "./router.ts";

// Ported from Harness `accounts.rs` and the placement half of `supervisor.rs`. Accounts,
// meters and per-thread placements persist in one JSON file; tokens stay in Keychain.

export { MAIN_ACCOUNT_ID };

const WindowSchema = Schema.Struct({ utilization: Schema.Number, resetsAt: Schema.Number });
const AccountSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(["signedIn", "token"]),
  reservedFor: Schema.NullOr(Schema.String),
  identity: Schema.NullOr(
    Schema.Struct({
      email: Schema.NullOr(Schema.String),
      organizationId: Schema.NullOr(Schema.String),
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  meter: Schema.Struct({
    fiveHour: Schema.NullOr(WindowSchema),
    sevenDay: Schema.NullOr(WindowSchema),
    status: Schema.Literals(["usable", "low", "dry", "needsSignIn"]),
    updatedAt: Schema.NullOr(Schema.Number),
  }),
});
const PlacementSchema = Schema.Struct({
  accountId: Schema.String,
  pinned: Schema.Boolean,
  /** The ticket the thread runs under, its own or inherited from a parent; units and forks read it. */
  ticketCode: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const WaitSchema = Schema.Struct({
  ticketCode: Schema.NullOr(Schema.String),
  chrome: Schema.Boolean,
  /** The cut run that waits to go on; older builds stored a wait for an account without it. */
  cut: Schema.optionalKey(
    Schema.Struct({
      runId: Schema.String,
      // Absent in the first build that stored a run, which only waited for Claude.
      reason: Schema.Literals(["limit", "unreachable"]).pipe(
        Schema.withDecodingDefault(Effect.succeed("unreachable" as const)),
      ),
      /** Times in a row Claude was lost without progress in between. */
      tries: Schema.Number,
    }),
  ),
});
export type Wait = typeof WaitSchema.Type;
const StateSchema = Schema.Struct({
  accounts: Schema.Array(AccountSchema),
  /** Under a key of their own: a version that knows no logins drops them, and refuses BRC. */
  logins: Schema.Array(AccountSchema).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  placements: Schema.Record(Schema.String, PlacementSchema),
  /** Whether each account's Chrome answered when a chat last used it. */
  chrome: Schema.Record(
    Schema.String,
    Schema.Struct({ state: Schema.Literals(["answered", "missing"]), at: Schema.Number }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Threads that run unattended (night queue): no Chrome, whatever their lineage says. */
  unattended: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Threads waiting for an account or for Claude, so a restart picks the wait up again. */
  waits: Schema.Record(Schema.String, WaitSchema).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
/** `accounts` holds the logins too; they are apart only in the file. */
type State = Omit<typeof StateSchema.Type, "logins">;
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(StateSchema));
const encodeState = Schema.encodeEffect(Schema.fromJsonString(StateSchema));

const MAIN: Account = {
  id: MAIN_ACCOUNT_ID,
  label: "Main",
  kind: "signedIn",
  reservedFor: null,
  identity: null,
  meter: EMPTY_METER,
};
const initialState: State = {
  accounts: [MAIN],
  placements: {},
  chrome: {},
  unattended: [],
  waits: {},
};
/** The same answer again is written at most this often: a testing run asks Chrome all the time. */
const CHROME_SEEN_EVERY = 60;

/** Each question starts Claude Code, so an account's limits are read at most this often. */
const LIMITS_EVERY = 5 * 60;

/** The clock the meters and their windows use. */
export const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1000)));

/** What the chat says of a turn refused for a limit while its session waits. */
export const LIMIT_WAIT_MESSAGE =
  "Claude usage limit reached. This session waits and continues by itself once an account has room.";

export class AccountWait extends Schema.TaggedError<AccountWait>()("AccountWait", {
  /** Epoch seconds when an account might take the session again; null when unknown. */
  until: Schema.NullOr(Schema.Number),
  /** The refused run is on hold and goes on by itself. */
  onHold: Schema.optional(Schema.Boolean),
}) {
  override get message(): string {
    return this.onHold === true
      ? LIMIT_WAIT_MESSAGE
      : "Every account that may run this session is out of usage.";
  }
  get code(): string | undefined {
    return this.onHold === true ? WAITS_FOR_PROVIDER_CODE : undefined;
  }
}

export class AccountRefused extends Schema.TaggedError<AccountRefused>()("AccountRefused", {
  detail: Schema.String,
}) {
  override get message(): string {
    return `No account may run this session: ${this.detail}.`;
  }
}

/** A change to an account that is refused; `detail` is told to the owner word for word. */
export class AccountChangeRefused extends Schema.TaggedError<AccountChangeRefused>()(
  "AccountChangeRefused",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class AccountStoreError extends Schema.TaggedError<AccountStoreError>()(
  "AccountStoreError",
  { operation: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Resolver account store ${this.operation} failed: ${this.detail}.`;
  }
}

export interface Placement {
  readonly accountId: string;
  /** Null for the signed-in account, which runs on the CLI's own login. */
  readonly token: string | null;
  /** The needs it was placed by, with the ticket inherited and Chrome off for unattended runs. */
  readonly needs: SessionNeeds;
  /** The verified folder and Chrome of an extra login; null for Main and token accounts. */
  readonly login: LoginLaunch | null;
}

/**
 * What a thread needs, once Harness's own records fill in what its shell lacks: a unit or fork
 * without its own code runs under its nearest placed parent's, and an unattended run never
 * gets Chrome.
 */
const resolveNeeds = (
  state: State,
  threadId: string,
  needs: SessionNeeds,
  parents: ReadonlyArray<string | null | undefined>,
): SessionNeeds => ({
  ticketCode:
    needs.ticketCode ??
    [threadId, ...parents]
      .map((id) => (id == null ? undefined : state.placements[id]?.ticketCode))
      .find((code) => code != null) ??
    null,
  chrome: needs.chrome && !state.unattended.includes(threadId),
});

type Fail = AccountWait | AccountRefused | AccountStoreError | Keychain.KeychainError;

export class AccountRouter extends Context.Service<
  AccountRouter,
  {
    /** The agent shell profile that unsets server-only keys, written when the service starts. */
    readonly agentShell: AgentShell;
    readonly list: () => Effect.Effect<ReadonlyArray<Account>, AccountStoreError>;
    /** Thread id → the account it runs on; unplaced threads run on Main. */
    readonly placements: () => Effect.Effect<
      Readonly<Record<string, { readonly accountId: string; readonly pinned: boolean }>>,
      AccountStoreError
    >;
    readonly addTokenAccount: (input: {
      readonly label: string;
      readonly reservedFor: string | null;
      readonly token: string;
      /** Who the token signs in as; lets the signed-in Chrome login be recognised as it. */
      readonly identity?: Identity | null;
    }) => Effect.Effect<Account, AccountStoreError | Keychain.KeychainError>;
    /** Says who a token signs in as; Main and a login are whoever is signed in there. */
    readonly setIdentity: (
      accountId: string,
      identity: Identity | null,
    ) => Effect.Effect<void, AccountChangeRefused | AccountStoreError>;
    readonly removeAccount: (
      id: string,
    ) => Effect.Effect<void, AccountChangeRefused | AccountStoreError | Keychain.KeychainError>;
    /**
     * The account a thread runs on now: its sticky or pinned one, else the one with most room.
     * `parents` (nearest first) lend their ticket to a thread whose shell carries none.
     */
    readonly placeThread: (input: {
      readonly threadId: string;
      readonly needs: SessionNeeds;
      readonly parents?: ReadonlyArray<string | null | undefined>;
    }) => Effect.Effect<Placement, Fail>;
    /** The needs `placeThread` would use, read from the thread's placement. */
    readonly resolveNeeds: (
      threadId: string,
      needs: SessionNeeds,
    ) => Effect.Effect<SessionNeeds, AccountStoreError>;
    /** Where this thread could run now, under the same rules as placing it. */
    readonly chooseFor: (input: {
      readonly threadId: string;
      readonly needs: SessionNeeds;
    }) => Effect.Effect<Choice, AccountStoreError>;
    /**
     * Whether a login is still signed in as the owner confirmed; if not, it is marked for
     * sign-in. True for any other account.
     */
    readonly checkLogin: (accountId: string) => Effect.Effect<boolean, AccountStoreError>;
    /** Who knows that a login is being signed in or removed; nothing starts on it meanwhile. */
    readonly refuseWhile: (
      changing: (accountId: string) => Effect.Effect<boolean>,
    ) => Effect.Effect<void>;
    /** The chats whose latest session was started on this login, wherever they are placed now. */
    readonly chatsOf: (loginId: string) => Effect.Effect<ReadonlyArray<string>>;
    /**
     * Whether the thread's live session may take another turn. False once the login it was
     * started on is gone, changing, or not signed in as confirmed.
     */
    readonly mayGoOn: (threadId: string) => Effect.Effect<boolean, AccountStoreError>;
    /** Adds a login, or replaces the one with its id. */
    readonly saveLogin: (login: Account) => Effect.Effect<void, AccountStoreError>;
    /** Forgets a login; its threads, pinned ones too, are placed anew. */
    readonly dropLogin: (accountId: string) => Effect.Effect<void, AccountStoreError>;
    /**
     * Before the first turn of the thread a chat rolls over into: it stays on the chat's account
     * when that has Chrome, because the pages and site sign-ins are there. Without extra logins
     * there is one Chrome, and nothing to keep.
     */
    readonly carryChrome: (from: string, to: string) => Effect.Effect<void, AccountStoreError>;
    /** Marks a thread, before its first turn, as an unattended run that gets no Chrome. */
    readonly markUnattended: (threadId: string) => Effect.Effect<void, AccountStoreError>;
    /** The owner wrote in the thread: it is attended again and gets Chrome. */
    readonly markAttended: (threadId: string) => Effect.Effect<void, AccountStoreError>;
    /**
     * Records (or clears, with null) that a thread waits for an account to have room, or, with
     * `cut`, for Claude to be reachable.
     */
    readonly setWaiting: (
      threadId: string,
      needs: SessionNeeds | null,
      cut?: Wait["cut"],
    ) => Effect.Effect<void, AccountStoreError>;
    readonly waits: () => Effect.Effect<Readonly<Record<string, Wait>>, AccountStoreError>;
    /** The thread was archived or deleted: its placement, pin, marks and wait go. */
    readonly dropThread: (threadId: string) => Effect.Effect<void, AccountStoreError>;
    /** Pins a thread to an account while it has room, or unpins it with null. */
    readonly setPin: (
      threadId: string,
      accountId: string | null,
    ) => Effect.Effect<void, AccountChangeRefused | AccountStoreError>;
    readonly recordRateLimit: (
      accountId: string,
      info: SDKRateLimitInfo,
    ) => Effect.Effect<void, AccountStoreError>;
    readonly recordUsageSnapshot: (
      accountId: string,
      limits: UsageSnapshot,
    ) => Effect.Effect<void, AccountStoreError>;
    /** Who asks Claude Code for an account's limits; null when it gave none. */
    readonly readLimitsWith: (
      read: (account: Account) => Effect.Effect<UsageSnapshot | null>,
    ) => Effect.Effect<void>;
    /**
     * Reads the limits of Main and the logins, or of one of them, unless that was done in the last
     * minutes or the account needs a sign-in. Without an answer nothing changes.
     */
    readonly askLimits: (accountId?: string) => Effect.Effect<void, AccountStoreError>;
    /** What a chat on this account last heard from its Chrome. */
    readonly recordChrome: (
      accountId: string,
      state: ChromeSeen["state"],
    ) => Effect.Effect<void, AccountStoreError>;
    readonly chromeSeen: () => Effect.Effect<
      Readonly<Record<string, ChromeSeen>>,
      AccountStoreError
    >;
    /** The email Main and each login are signed in as right now, by account id. */
    readonly signedInAs: () => Effect.Effect<
      Readonly<Record<string, string | null>>,
      AccountStoreError
    >;
    readonly markNeedsSignIn: (accountId: string) => Effect.Effect<void, AccountStoreError>;
    /**
     * A turn ran on the account again: a "needs sign-in" mark clears, a login's only when
     * `checkLogin` is true.
     */
    readonly markSignedIn: (accountId: string) => Effect.Effect<void, AccountStoreError>;
    /**
     * After a turn. A limit hit marks the account dry and moves the thread with a continuation
     * (or waits); at 98% it moves to a roomier account; at 80% context it asks for a rollover.
     * A move changes the placement, so the next query resumes under the new account's token.
     */
    readonly settleTurn: (input: {
      readonly threadId: string;
      readonly needs: SessionNeeds;
      readonly limitHit: boolean;
      readonly fill: number | null;
    }) => Effect.Effect<TurnEndPlan, AccountStoreError>;
  }
>()("t3/harness/accounts/AccountRouter") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const runner = yield* ProcessRunner.ProcessRunner;
  const keychain = Effect.provideService(ProcessRunner.ProcessRunner, runner);
  const file = path.join(config.stateDir, "harness-accounts.json");
  const lock = yield* Semaphore.make(1);
  const random = yield* SecureRandom.SecureRandom;
  const hostEnvironment = yield* HostProcess.Environment;
  const agentShell = yield* writeAgentShell({
    home: hostEnvironment.ZDOTDIR ?? (yield* HostProcess.HomeDirectory),
    dir: path.join(config.stateDir, "harness-agent-shell"),
  }).pipe(
    Effect.mapError(
      (cause) => new AccountStoreError({ operation: "agentShell", detail: cause.message }),
    ),
  );

  const home = yield* HostProcess.HomeDirectory;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const claudeJsonOf = (account: Account) =>
    isLogin(account)
      ? path.join(linkedHomeDir(home, slugOfLogin(account.id)), ".claude.json")
      : path.join(home, ".claude.json");
  /** Who Main or a login is signed in as right now. */
  const liveIdentity = (account: Account) =>
    readLoginIdentity(claudeJsonOf(account)).pipe(Effect.provide(services));
  // Main is whoever the shared ~/.claude is signed in as right now; it is read only when a
  // reserved account names an identity to compare with. A login's stays the confirmed one.
  const withSignedInIdentity = (accounts: ReadonlyArray<Account>) =>
    accounts.some((account) => account.reservedFor !== null && account.identity !== null)
      ? Effect.forEach(accounts, (account) =>
          account.id === MAIN_ACCOUNT_ID
            ? Effect.map(liveIdentity(account), (identity) => ({ ...account, identity }))
            : Effect.succeed(account),
        )
      : Effect.succeed(accounts);

  const storeError = (operation: string) => (cause: { readonly message: string }) =>
    new AccountStoreError({ operation, detail: cause.message });

  const read = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false)))) {
      return initialState;
    }
    const { logins, ...stored } = yield* fileSystem
      .readFileString(file)
      .pipe(Effect.flatMap(decodeState));
    const state: State = { ...stored, accounts: [...stored.accounts, ...logins] };
    // Main always exists: Chrome sessions of open tickets have nowhere else to go.
    return state.accounts.some((account) => account.id === MAIN_ACCOUNT_ID)
      ? state
      : { ...state, accounts: [MAIN, ...state.accounts] };
  }).pipe(Effect.mapError(storeError("read")));

  const write = Effect.fn("AccountRouter.write")(
    function* (state: State) {
      const staging = `${file}.tmp`;
      yield* fileSystem.makeDirectory(config.stateDir, { recursive: true });
      yield* fileSystem.writeFileString(
        staging,
        yield* encodeState({
          ...state,
          accounts: state.accounts.filter((account) => !isLogin(account)),
          logins: state.accounts.filter(isLogin),
        }),
      );
      yield* fileSystem.rename(staging, file);
    },
    Effect.mapError(storeError("write")),
  );

  const update = <A, E>(
    change: (state: State, now: number) => Effect.Effect<readonly [A, State], E>,
  ): Effect.Effect<A, E | AccountStoreError> =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* read;
        const [result, after] = yield* change(before, yield* nowSeconds);
        if (after !== before) yield* write(after);
        return result;
      }),
    );

  const setMeter = (state: State, accountId: string, next: (meter: Meter) => Meter): State => ({
    ...state,
    accounts: state.accounts.map((account) =>
      account.id === accountId ? { ...account, meter: next(account.meter) } : account,
    ),
  });

  /** Only signing in clears a login's mark: an event of another chat says nothing about it. */
  const keepingMark = (state: State, accountId: string, next: (meter: Meter) => Meter): State => {
    const login = state.accounts.find((account) => account.id === accountId && isLogin(account));
    return setMeter(state, accountId, (meter) =>
      login !== undefined && meter.status === "needsSignIn"
        ? { ...next(meter), status: "needsSignIn" }
        : next(meter),
    );
  };

  const runningCounts = (state: State) => {
    const counts = new Map<string, number>();
    for (const placement of Object.values(state.placements)) {
      counts.set(placement.accountId, (counts.get(placement.accountId) ?? 0) + 1);
    }
    return counts;
  };

  const tokenOf = (account: Account) =>
    account.kind === "signedIn"
      ? Effect.succeed(null)
      : Keychain.loadToken(account.id).pipe(keychain);

  const markNeedsSignIn = Effect.fn("AccountRouter.markNeedsSignIn")(function* (accountId: string) {
    yield* update((state, now) =>
      Effect.succeed([
        undefined,
        setMeter(state, accountId, (meter) => ({
          ...meter,
          status: "needsSignIn" as const,
          updatedAt: now,
        })),
      ] as const),
    );
  });

  const checkLogin = Effect.fn("AccountRouter.checkLogin")(function* (accountId: string) {
    const account = (yield* read).accounts.find((entry) => entry.id === accountId);
    if (account === undefined || !isLogin(account)) return true;
    const live = yield* readSettledIdentity(claudeJsonOf(account)).pipe(Effect.provide(services));
    if (isConfirmed(account.identity, live)) return true;
    yield* markNeedsSignIn(accountId);
    return false;
  });

  const limitsReadAt = new Map<string, number>();
  let readLimits = (_account: Account): Effect.Effect<UsageSnapshot | null> => Effect.succeed(null);
  const recordUsageSnapshot = Effect.fn("AccountRouter.recordUsageSnapshot")(function* (
    accountId: string,
    limits: UsageSnapshot,
  ) {
    limitsReadAt.set(accountId, yield* nowSeconds);
    yield* update((state, now) =>
      Effect.succeed([
        undefined,
        keepingMark(state, accountId, (meter) => applyUsageSnapshot(meter, limits, now)),
      ] as const),
    );
  });

  let isChanging = (_accountId: string): Effect.Effect<boolean> => Effect.succeed(false);
  /** Thread → the login its latest session was started on; a restart ends every session. */
  const startedOn = new Map<string, string>();
  /** The accounts as a choice may see them: a login that cannot start now is as good as signed out. */
  const startable = (accounts: ReadonlyArray<Account>, refused: ReadonlyMap<string, unknown>) =>
    Effect.forEach(accounts, (account) =>
      isLogin(account)
        ? Effect.map(isChanging(account.id), (changing) =>
            changing || refused.has(account.id)
              ? { ...account, meter: { ...account.meter, status: "needsSignIn" as const } }
              : account,
          )
        : Effect.succeed(account),
    );

  /** Why a login that may not run cannot, for its chat: signed out, or signed in as someone else. */
  const loginProblem = Effect.fnUntraced(function* (login: Account) {
    if (yield* isChanging(login.id)) {
      return `The ${login.label} login is being signed in or removed. Nothing ran. Try again when that is done`;
    }
    const live = yield* liveIdentity(login);
    if (login.identity === null && live?.email != null) {
      return `The ${login.label} login is not confirmed yet. Confirm it under Accounts & usage`;
    }
    const confirmed = login.identity?.email;
    return live?.email == null || confirmed == null || isConfirmed(login.identity, live)
      ? signedOutReason(login)
      : `The ${login.label} login is now signed in as ${live.email}, not ${confirmed}. Nothing ran. Check it under Accounts & usage`;
  });

  /** Verifies a login right before it starts a session; whatever is wrong refuses the start. */
  const launchOf = Effect.fnUntraced(function* (login: Account, threadId: string) {
    startedOn.set(threadId, login.id);
    const configDir = yield* ensureLinkedHome({ home, slug: slugOfLogin(login.id) }).pipe(
      Effect.provide(services),
      Effect.mapError(
        (error) =>
          new AccountRefused({
            detail:
              error._tag === "LinkedHomeBroken"
                ? `The ${login.label} login no longer shares your rules (${error.entry}). Nothing ran`
                : `The ${login.label} login's folder could not be checked. Nothing ran`,
          }),
      ),
    );
    const confirmed = yield* checkLogin(login.id);
    // Read again: the owner may have begun to sign it in or to remove it since it was chosen.
    const now = (yield* read).accounts.find((account) => account.id === login.id);
    if (!confirmed || now === undefined || !isUsableLogin(now) || (yield* isChanging(login.id))) {
      return yield* new AccountRefused({ detail: yield* loginProblem(login) });
    }
    return {
      configDir,
      label: login.label,
      email: login.identity?.email ?? "",
      mcpServers: yield* ownerMcpServers(home).pipe(Effect.provide(services)),
    } satisfies LoginLaunch;
  });

  return AccountRouter.of({
    agentShell,
    list: Effect.fn("AccountRouter.list")(function* () {
      return (yield* read).accounts;
    }),
    placements: Effect.fn("AccountRouter.placements")(function* () {
      return (yield* read).placements;
    }),

    addTokenAccount: Effect.fn("AccountRouter.addTokenAccount")(function* (input) {
      const id = `acct-${(yield* random.uuidV4()).slice(0, 8)}`;
      yield* Keychain.storeToken(id, input.token).pipe(keychain);
      const account: Account = {
        id,
        label: input.label.trim() || id,
        kind: "token",
        reservedFor: input.reservedFor?.trim().toUpperCase() || null,
        identity: input.identity ?? null,
        meter: EMPTY_METER,
      };
      return yield* update((state) =>
        Effect.succeed([account, { ...state, accounts: [...state.accounts, account] }] as const),
      ).pipe(Effect.tapError(() => Keychain.deleteToken(id).pipe(keychain, Effect.ignore)));
    }),

    setIdentity: Effect.fn("AccountRouter.setIdentity")(function* (accountId, identity) {
      yield* update((state) => {
        const target = state.accounts.find((account) => account.id === accountId);
        if (target?.kind !== "token") {
          return Effect.fail(
            new AccountChangeRefused({
              detail:
                target === undefined
                  ? "That account is gone."
                  : isLogin(target)
                    ? `The ${target.label} login is confirmed by signing it in, not by typing who it is.`
                    : `${target.label} is whoever it is signed in as, so there is nothing to type here.`,
            }),
          );
        }
        return Effect.succeed([
          undefined,
          {
            ...state,
            accounts: state.accounts.map((account) =>
              account === target ? { ...account, identity } : account,
            ),
          },
        ] as const);
      });
    }),

    removeAccount: Effect.fn("AccountRouter.removeAccount")(function* (id) {
      // Only a known token account's Keychain item goes: an unknown id never names another item.
      const removed = yield* update((state) => {
        const account = state.accounts.find((entry) => entry.id === id);
        if (account === undefined) return Effect.succeed([false, state] as const);
        if (account.kind === "signedIn") {
          return Effect.fail(
            new AccountChangeRefused({ detail: `${account.label} cannot be removed.` }),
          );
        }
        // Only the supervisor knows what is running; a pin to the account stays so the
        // pinned thread is refused, not silently moved. Other threads are placed again.
        const placements = Object.fromEntries(
          Object.entries(state.placements).filter(
            ([, placement]) => placement.accountId !== id || placement.pinned,
          ),
        );
        return Effect.succeed([
          true,
          { ...state, accounts: state.accounts.filter((entry) => entry.id !== id), placements },
        ] as const);
      });
      if (removed) yield* Keychain.deleteToken(id).pipe(keychain);
    }),

    placeThread: Effect.fn("AccountRouter.placeThread")(function* (input) {
      const threadId = input.threadId;
      /** Logins chosen here that turned out not to start, with what the chat is told. */
      const refused = new Map<string, AccountRefused>();
      // An account whose token is gone is marked and passed over, at most once per account.
      for (let attempt = 0; ; attempt++) {
        const [account, needs, before] = yield* update((state, now) =>
          Effect.gen(function* () {
            const needs = resolveNeeds(state, threadId, input.needs, input.parents ?? []);
            const keep = (chosen: Account, pinned: boolean) => {
              const before = state.placements[threadId];
              const after = { accountId: chosen.id, pinned, ticketCode: needs.ticketCode };
              const same =
                before?.accountId === after.accountId &&
                before.pinned === after.pinned &&
                (before.ticketCode ?? null) === after.ticketCode;
              return [
                [chosen, needs, before] as const,
                same ? state : { ...state, placements: { ...state.placements, [threadId]: after } },
              ] as const;
            };
            const accounts = yield* startable(yield* withSignedInIdentity(state.accounts), refused);
            const current = state.placements[threadId];
            const placed = accounts.find((entry) => entry.id === current?.accountId);
            const allowed = eligible(accounts, needs);
            // A pin holds only while its account has room (owner, 2026-12-19).
            const pinHolds =
              current?.pinned === true &&
              (placed === undefined ||
                (isUsableLogin(placed) && standing(placed.meter, now, SWITCH_AT) !== "out"));
            if (pinHolds) {
              // A pin never overrides the Chrome or reserved-ticket rules.
              if (placed === undefined || !allowed.some((entry) => entry.id === placed.id)) {
                return yield* new AccountRefused({
                  detail:
                    placed === undefined
                      ? "the pinned account is gone"
                      : (refusal(placed, needs) ?? `${placed.label} may not run this ticket`),
                });
              }
              return keep(placed, true);
            }
            if (
              placed !== undefined &&
              allowed.some((entry) => entry.id === placed.id) &&
              standing(placed.meter, now, SWITCH_AT) !== "out"
            ) {
              return keep(placed, current?.pinned === true);
            }
            const choice =
              stay(accounts, needs, current?.accountId, now) ??
              choose(accounts, needs, runningCounts(state), now);
            if (choice._tag === "Wait") return yield* new AccountWait({ until: choice.until });
            if (choice._tag === "NoEligibleAccount") {
              const lost = signedOutLogin(accounts, needs, current?.accountId);
              const why = lost === undefined ? undefined : refused.get(lost.id);
              if (why !== undefined) return yield* why;
              return yield* new AccountRefused({
                detail: lost === undefined ? choice.reason : yield* loginProblem(lost),
              });
            }
            return keep(
              accounts.find((entry) => entry.id === choice.id)!,
              false,
            );
          }),
        );
        if (isLogin(account)) {
          const login = yield* launchOf(account, threadId).pipe(
            Effect.catchTags({
              AccountRefused: (why) =>
                // It never ran there, so it is not tied to it: chosen again, without that login.
                update((state) => {
                  const { [threadId]: placed, ...others } = state.placements;
                  return Effect.succeed([
                    null,
                    placed?.accountId !== account.id || before?.accountId === account.id
                      ? state
                      : {
                          ...state,
                          placements:
                            before === undefined ? others : { ...others, [threadId]: before },
                        },
                  ] as const);
                }).pipe(Effect.tap(() => Effect.sync(() => refused.set(account.id, why)))),
            }),
          );
          if (login === null) continue;
          return { accountId: account.id, token: null, needs, login };
        }
        startedOn.delete(threadId);
        const token = yield* tokenOf(account);
        if (account.kind === "signedIn" || token !== null) {
          return { accountId: account.id, token, needs, login: null };
        }
        yield* markNeedsSignIn(account.id);
        if (attempt >= 8)
          return yield* new AccountRefused({ detail: `${account.label} has no token in Keychain` });
      }
    }),

    resolveNeeds: Effect.fn("AccountRouter.resolveNeeds")(function* (threadId, needs) {
      return resolveNeeds(yield* read, threadId, needs, []);
    }),

    chooseFor: Effect.fn("AccountRouter.chooseFor")(function* ({ threadId, needs }) {
      const state = yield* read;
      const accounts = yield* startable(yield* withSignedInIdentity(state.accounts), new Map());
      const now = yield* nowSeconds;
      return (
        stay(accounts, needs, state.placements[threadId]?.accountId, now) ??
        choose(accounts, needs, runningCounts(state), now)
      );
    }),

    checkLogin,

    refuseWhile: Effect.fn("AccountRouter.refuseWhile")((changing) =>
      Effect.sync(() => {
        isChanging = changing;
      }),
    ),

    chatsOf: Effect.fn("AccountRouter.chatsOf")((loginId) =>
      Effect.sync(() =>
        Array.from(startedOn)
          .filter(([, id]) => id === loginId)
          .map(([threadId]) => threadId),
      ),
    ),

    mayGoOn: Effect.fn("AccountRouter.mayGoOn")(function* (threadId) {
      const loginId = startedOn.get(threadId);
      if (loginId === undefined) return true;
      const login = (yield* read).accounts.find((account) => account.id === loginId);
      return (
        login !== undefined &&
        isUsableLogin(login) &&
        !(yield* isChanging(loginId)) &&
        (yield* checkLogin(loginId))
      );
    }),

    saveLogin: Effect.fn("AccountRouter.saveLogin")(function* (login) {
      yield* update((state) => {
        const known = state.accounts.some((account) => account.id === login.id);
        return Effect.succeed([
          undefined,
          {
            ...state,
            accounts: known
              ? state.accounts.map((account) => (account.id === login.id ? login : account))
              : [...state.accounts, login],
          },
        ] as const);
      });
    }),

    dropLogin: Effect.fn("AccountRouter.dropLogin")(function* (accountId) {
      yield* update((state) =>
        Effect.succeed([
          undefined,
          {
            ...state,
            accounts: state.accounts.filter(
              (account) => account.id !== accountId || !isLogin(account),
            ),
            placements: Object.fromEntries(
              Object.entries(state.placements).filter(
                ([, placement]) => placement.accountId !== accountId,
              ),
            ),
            chrome: Object.fromEntries(
              Object.entries(state.chrome).filter(([id]) => id !== accountId),
            ),
          },
        ] as const),
      );
    }),

    carryChrome: Effect.fn("AccountRouter.carryChrome")(function* (from, to) {
      yield* update((state) => {
        const placement = state.placements[from];
        const account = state.accounts.find((entry) => entry.id === placement?.accountId);
        return Effect.succeed([
          undefined,
          placement === undefined ||
          account?.kind !== "signedIn" ||
          !state.accounts.some(isLogin) ||
          state.unattended.includes(from)
            ? state
            : {
                ...state,
                placements: { ...state.placements, [to]: { ...placement, pinned: false } },
              },
        ] as const);
      });
    }),

    markUnattended: Effect.fn("AccountRouter.markUnattended")(function* (threadId) {
      yield* update((state) =>
        Effect.succeed([
          undefined,
          state.unattended.includes(threadId)
            ? state
            : { ...state, unattended: [...state.unattended, threadId] },
        ] as const),
      );
    }),

    markAttended: Effect.fn("AccountRouter.markAttended")(function* (threadId) {
      yield* update((state) =>
        Effect.succeed([
          undefined,
          state.unattended.includes(threadId)
            ? { ...state, unattended: state.unattended.filter((id) => id !== threadId) }
            : state,
        ] as const),
      );
    }),

    setWaiting: Effect.fn("AccountRouter.setWaiting")(function* (threadId, needs, cut) {
      yield* update((state) => {
        if (needs === null && state.waits[threadId] === undefined) {
          return Effect.succeed([undefined, state] as const);
        }
        const { [threadId]: _dropped, ...rest } = state.waits;
        return Effect.succeed([
          undefined,
          {
            ...state,
            waits:
              needs === null
                ? rest
                : { ...rest, [threadId]: cut === undefined ? needs : { ...needs, cut } },
          },
        ] as const);
      });
    }),

    waits: Effect.fn("AccountRouter.waits")(function* () {
      return (yield* read).waits;
    }),

    dropThread: Effect.fn("AccountRouter.dropThread")(function* (threadId) {
      yield* update((state) => {
        const known =
          state.placements[threadId] !== undefined ||
          state.waits[threadId] !== undefined ||
          state.unattended.includes(threadId);
        if (!known) return Effect.succeed([undefined, state] as const);
        const { [threadId]: _placement, ...placements } = state.placements;
        const { [threadId]: _wait, ...waits } = state.waits;
        return Effect.succeed([
          undefined,
          {
            ...state,
            placements,
            waits,
            unattended: state.unattended.filter((id) => id !== threadId),
          },
        ] as const);
      });
    }),

    setPin: Effect.fn("AccountRouter.setPin")(function* (threadId, accountId) {
      yield* update((state) => {
        if (accountId === null) {
          const current = state.placements[threadId];
          return Effect.succeed([
            undefined,
            current === undefined
              ? state
              : {
                  ...state,
                  placements: { ...state.placements, [threadId]: { ...current, pinned: false } },
                },
          ] as const);
        }
        if (!state.accounts.some((account) => account.id === accountId)) {
          return Effect.fail(new AccountChangeRefused({ detail: "That account is gone." }));
        }
        return Effect.succeed([
          undefined,
          {
            ...state,
            placements: {
              ...state.placements,
              [threadId]: { ...state.placements[threadId], accountId, pinned: true },
            },
          },
        ] as const);
      });
    }),

    recordRateLimit: Effect.fn("AccountRouter.recordRateLimit")(function* (accountId, info) {
      yield* update((state, now) =>
        Effect.succeed([
          undefined,
          keepingMark(state, accountId, (meter) => applyRateLimit(meter, info, now)),
        ] as const),
      );
    }),

    recordUsageSnapshot,

    readLimitsWith: Effect.fn("AccountRouter.readLimitsWith")((read) =>
      Effect.sync(() => {
        readLimits = read;
      }),
    ),

    askLimits: Effect.fn("AccountRouter.askLimits")(function* (accountId) {
      const now = yield* nowSeconds;
      const due = (yield* read).accounts.filter(
        (account) =>
          (accountId === undefined || account.id === accountId) &&
          account.kind === "signedIn" &&
          account.meter.status !== "needsSignIn" &&
          isUsableLogin(account) &&
          now >= (limitsReadAt.get(account.id) ?? -Infinity) + LIMITS_EVERY,
      );
      yield* Effect.forEach(
        due,
        Effect.fnUntraced(function* (account) {
          if (yield* isChanging(account.id)) return;
          limitsReadAt.set(account.id, now);
          const limits = yield* readLimits(account);
          // Signed in or removed meanwhile: nobody knows whose limits these are.
          if (limits === null || (yield* isChanging(account.id))) return;
          yield* recordUsageSnapshot(account.id, limits);
        }),
        { concurrency: "unbounded", discard: true },
      );
    }),

    recordChrome: Effect.fn("AccountRouter.recordChrome")(function* (accountId, seen) {
      yield* update((state, now) => {
        const last = state.chrome[accountId];
        const known = state.accounts.some((account) => account.id === accountId);
        return Effect.succeed([
          undefined,
          !known || (last?.state === seen && now - last.at < CHROME_SEEN_EVERY)
            ? state
            : { ...state, chrome: { ...state.chrome, [accountId]: { state: seen, at: now } } },
        ] as const);
      });
    }),

    chromeSeen: Effect.fn("AccountRouter.chromeSeen")(function* () {
      return (yield* read).chrome;
    }),

    signedInAs: Effect.fn("AccountRouter.signedInAs")(function* () {
      const signedIn = (yield* read).accounts.filter((account) => account.kind === "signedIn");
      return Object.fromEntries(
        yield* Effect.forEach(signedIn, (account) =>
          Effect.map(liveIdentity(account), (live) => [account.id, live?.email ?? null] as const),
        ),
      );
    }),

    markNeedsSignIn,

    markSignedIn: Effect.fn("AccountRouter.markSignedIn")(function* (accountId) {
      if (!(yield* checkLogin(accountId))) return;
      yield* update((state, now) =>
        Effect.succeed([
          undefined,
          state.accounts.some(
            (account) => account.id === accountId && account.meter.status === "needsSignIn",
          )
            ? setMeter(state, accountId, (meter) => ({
                ...meter,
                status: "usable" as const,
                updatedAt: now,
              }))
            : state,
        ] as const),
      );
    }),

    settleTurn: Effect.fn("AccountRouter.settleTurn")(function* (input) {
      return yield* update((before, now) =>
        Effect.gen(function* () {
          const placement = before.placements[input.threadId];
          if (placement === undefined) {
            return [{ relocation: null, rollover: null }, before] as const;
          }
          // A limit the stream did not announce must still keep the next choice off this account.
          // Stamped, so a window that reset before the cut does not clear the mark.
          const state = input.limitHit
            ? setMeter(before, placement.accountId, (stored) => {
                const meter = currentMeter(stored, now);
                return meter.status === "usable" || meter.status === "low"
                  ? { ...meter, status: "dry", updatedAt: now }
                  : stored;
              })
            : before;
          const accounts = yield* withSignedInIdentity(state.accounts);
          const plan = planTurnEnd({
            accounts,
            current: placement.accountId,
            needs: input.needs,
            pinned: placement.pinned,
            limitHit: input.limitHit,
            fill: input.fill,
            running: runningCounts(state),
            now,
          });
          const moved =
            plan.relocation?._tag === "Move"
              ? {
                  ...state,
                  placements: {
                    ...state.placements,
                    [input.threadId]: {
                      ...placement,
                      accountId: plan.relocation.to,
                      pinned: false,
                    },
                  },
                }
              : state;
          return [plan, moved] as const;
        }),
      );
    }),
  });
});

export const layer = Layer.effect(AccountRouter, make);
