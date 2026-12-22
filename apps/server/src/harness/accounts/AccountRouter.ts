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
import { writeAgentShell, type AgentShell } from "./queryOptions.ts";
import {
  applyRateLimit,
  applyUsageSnapshot,
  EMPTY_METER,
  standing,
  type Meter,
  type UsageSnapshotWindow,
} from "./meter.ts";
import {
  choose,
  eligible,
  type Choice,
  planTurnEnd,
  refusal,
  SWITCH_AT,
  type Account,
  type Identity,
  type SessionNeeds,
  type TurnEndPlan,
} from "./router.ts";

// Ported from Harness `accounts.rs` and the placement half of `supervisor.rs`. Accounts,
// meters and per-thread placements persist in one JSON file; tokens stay in Keychain.

export const MAIN_ACCOUNT_ID = "main";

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
  placements: Schema.Record(Schema.String, PlacementSchema),
  /** Threads that run unattended (night queue): no Chrome, whatever their lineage says. */
  unattended: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Threads waiting for an account or for Claude, so a restart picks the wait up again. */
  waits: Schema.Record(Schema.String, WaitSchema).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
type State = typeof StateSchema.Type;
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(StateSchema));
// Only who the CLI is signed in as; ~/.claude.json holds no tokens.
const decodeClaudeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      oauthAccount: Schema.optional(
        Schema.Struct({
          emailAddress: Schema.optional(Schema.String),
          organizationUuid: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
);
const encodeState = Schema.encodeEffect(Schema.fromJsonString(StateSchema));

const MAIN: Account = {
  id: MAIN_ACCOUNT_ID,
  label: "Main",
  kind: "signedIn",
  reservedFor: null,
  identity: null,
  meter: EMPTY_METER,
};
const initialState: State = { accounts: [MAIN], placements: {}, unattended: [], waits: {} };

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
    readonly setIdentity: (
      accountId: string,
      identity: Identity | null,
    ) => Effect.Effect<void, AccountStoreError>;
    readonly removeAccount: (
      id: string,
    ) => Effect.Effect<void, AccountRefused | AccountStoreError | Keychain.KeychainError>;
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
    /** Where a session with these needs could run now, under the same rules as placing it. */
    readonly chooseFor: (needs: SessionNeeds) => Effect.Effect<Choice, AccountStoreError>;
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
    ) => Effect.Effect<void, AccountRefused | AccountStoreError>;
    readonly recordRateLimit: (
      accountId: string,
      info: SDKRateLimitInfo,
    ) => Effect.Effect<void, AccountStoreError>;
    readonly recordUsageSnapshot: (
      accountId: string,
      limits: {
        readonly five_hour?: UsageSnapshotWindow | null;
        readonly seven_day?: UsageSnapshotWindow | null;
      },
    ) => Effect.Effect<void, AccountStoreError>;
    readonly markNeedsSignIn: (accountId: string) => Effect.Effect<void, AccountStoreError>;
    /** A turn ran on the account again: a "needs sign-in" mark clears. */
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
  const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1000)));
  const hostEnvironment = yield* HostProcess.Environment;
  const agentShell = yield* writeAgentShell({
    home: hostEnvironment.ZDOTDIR ?? (yield* HostProcess.HomeDirectory),
    dir: path.join(config.stateDir, "harness-agent-shell"),
  }).pipe(
    Effect.mapError(
      (cause) => new AccountStoreError({ operation: "agentShell", detail: cause.message }),
    ),
  );

  const claudeJson = path.join(yield* HostProcess.HomeDirectory, ".claude.json");
  // The signed-in account is whoever the shared ~/.claude is signed in as right now; it is
  // read only when a reserved account names an identity to compare with.
  const withSignedInIdentity = (accounts: ReadonlyArray<Account>) =>
    accounts.some((account) => account.reservedFor !== null && account.identity !== null)
      ? fileSystem.readFileString(claudeJson).pipe(
          Effect.flatMap(decodeClaudeJson),
          Effect.map(({ oauthAccount }): Identity | null =>
            oauthAccount === undefined
              ? null
              : {
                  email: oauthAccount.emailAddress?.trim() || null,
                  organizationId: oauthAccount.organizationUuid?.trim() || null,
                },
          ),
          Effect.orElseSucceed(() => null),
          Effect.map((identity) =>
            accounts.map((account) =>
              account.kind === "signedIn" ? { ...account, identity } : account,
            ),
          ),
        )
      : Effect.succeed(accounts);

  const storeError = (operation: string) => (cause: { readonly message: string }) =>
    new AccountStoreError({ operation, detail: cause.message });

  const read = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false)))) {
      return initialState;
    }
    const state = yield* fileSystem.readFileString(file).pipe(Effect.flatMap(decodeState));
    // The signed-in account always exists: Chrome sessions have nowhere else to go.
    return state.accounts.some((account) => account.kind === "signedIn")
      ? state
      : { ...state, accounts: [MAIN, ...state.accounts] };
  }).pipe(Effect.mapError(storeError("read")));

  const write = Effect.fn("AccountRouter.write")(
    function* (state: State) {
      const staging = `${file}.tmp`;
      yield* fileSystem.makeDirectory(config.stateDir, { recursive: true });
      yield* fileSystem.writeFileString(staging, yield* encodeState(state));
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
      yield* update((state) =>
        Effect.succeed([
          undefined,
          {
            ...state,
            accounts: state.accounts.map((account) =>
              account.id === accountId && account.kind === "token"
                ? { ...account, identity }
                : account,
            ),
          },
        ] as const),
      );
    }),

    removeAccount: Effect.fn("AccountRouter.removeAccount")(function* (id) {
      // Only a known token account's Keychain item goes: an unknown id never names another item.
      const removed = yield* update((state) => {
        const account = state.accounts.find((entry) => entry.id === id);
        if (account === undefined) return Effect.succeed([false, state] as const);
        if (account.kind === "signedIn") {
          return Effect.fail(
            new AccountRefused({ detail: "the signed-in account cannot be removed" }),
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
      // An account whose token is gone is marked and passed over, at most once per account.
      for (let attempt = 0; ; attempt++) {
        const [account, needs] = yield* update((state, now) =>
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
                [chosen, needs] as const,
                same ? state : { ...state, placements: { ...state.placements, [threadId]: after } },
              ] as const;
            };
            const accounts = yield* withSignedInIdentity(state.accounts);
            const current = state.placements[threadId];
            const placed = accounts.find((entry) => entry.id === current?.accountId);
            const allowed = eligible(accounts, needs);
            // A pin holds only while its account has room (owner, 2026-12-19).
            const pinHolds =
              current?.pinned === true &&
              (placed === undefined || standing(placed.meter, now, SWITCH_AT) !== "out");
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
            const choice = choose(accounts, needs, runningCounts(state), now);
            if (choice._tag === "Wait") return yield* new AccountWait({ until: choice.until });
            if (choice._tag === "NoEligibleAccount") {
              return yield* new AccountRefused({ detail: choice.reason });
            }
            return keep(
              accounts.find((entry) => entry.id === choice.id)!,
              false,
            );
          }),
        );
        const token = yield* tokenOf(account);
        if (account.kind === "signedIn" || token !== null) {
          return { accountId: account.id, token, needs };
        }
        yield* update((state, now) =>
          Effect.succeed([
            undefined,
            setMeter(state, account.id, (meter) => ({
              ...meter,
              status: "needsSignIn",
              updatedAt: now,
            })),
          ] as const),
        );
        if (attempt >= 8)
          return yield* new AccountRefused({ detail: `${account.label} has no token in Keychain` });
      }
    }),

    resolveNeeds: Effect.fn("AccountRouter.resolveNeeds")(function* (threadId, needs) {
      return resolveNeeds(yield* read, threadId, needs, []);
    }),

    chooseFor: Effect.fn("AccountRouter.chooseFor")(function* (needs) {
      const state = yield* read;
      return choose(
        yield* withSignedInIdentity(state.accounts),
        needs,
        runningCounts(state),
        yield* nowSeconds,
      );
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
          return Effect.fail(new AccountRefused({ detail: `no account ${accountId}` }));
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
          setMeter(state, accountId, (meter) => applyRateLimit(meter, info, now)),
        ] as const),
      );
    }),

    recordUsageSnapshot: Effect.fn("AccountRouter.recordUsageSnapshot")(
      function* (accountId, limits) {
        yield* update((state, now) =>
          Effect.succeed([
            undefined,
            setMeter(state, accountId, (meter) => applyUsageSnapshot(meter, limits, now)),
          ] as const),
        );
      },
    ),

    markNeedsSignIn: Effect.fn("AccountRouter.markNeedsSignIn")(function* (accountId) {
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
    }),

    markSignedIn: Effect.fn("AccountRouter.markSignedIn")(function* (accountId) {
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
            ? setMeter(before, placement.accountId, (meter) =>
                meter.status === "usable" || meter.status === "low"
                  ? { ...meter, status: "dry", updatedAt: now }
                  : meter,
              )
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
