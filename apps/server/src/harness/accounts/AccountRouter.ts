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
const PlacementSchema = Schema.Struct({ accountId: Schema.String, pinned: Schema.Boolean });
const StateSchema = Schema.Struct({
  accounts: Schema.Array(AccountSchema),
  placements: Schema.Record(Schema.String, PlacementSchema),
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
const initialState: State = { accounts: [MAIN], placements: {} };

export class AccountWait extends Schema.TaggedError<AccountWait>()("AccountWait", {
  /** Epoch seconds when an account might take the session again; null when unknown. */
  until: Schema.NullOr(Schema.Number),
}) {
  override get message(): string {
    return "Every account that may run this session is out of usage.";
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
    return `Harness account store ${this.operation} failed: ${this.detail}.`;
  }
}

export interface Placement {
  readonly accountId: string;
  /** Null for the signed-in account, which runs on the CLI's own login. */
  readonly token: string | null;
}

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
    /** The account a thread runs on now: its sticky or pinned one, else the one with most room. */
    readonly placeThread: (input: {
      readonly threadId: string;
      readonly needs: SessionNeeds;
    }) => Effect.Effect<Placement, Fail>;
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

export const make = Effect.gen(function* () {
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
      yield* update((state) => {
        const account = state.accounts.find((entry) => entry.id === id);
        if (account === undefined) return Effect.succeed([undefined, state] as const);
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
          undefined,
          { accounts: state.accounts.filter((entry) => entry.id !== id), placements },
        ] as const);
      });
      yield* Keychain.deleteToken(id).pipe(keychain);
    }),

    placeThread: Effect.fn("AccountRouter.placeThread")(function* ({ threadId, needs }) {
      // An account whose token is gone is marked and passed over, at most once per account.
      for (let attempt = 0; ; attempt++) {
        const account = yield* update((state, now) =>
          Effect.gen(function* () {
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
              return [placed, state] as const;
            }
            if (
              placed !== undefined &&
              allowed.some((entry) => entry.id === placed.id) &&
              standing(placed.meter, now, SWITCH_AT) !== "out"
            ) {
              return [placed, state] as const;
            }
            const choice = choose(accounts, needs, runningCounts(state), now);
            if (choice._tag === "Wait") return yield* new AccountWait({ until: choice.until });
            if (choice._tag === "NoEligibleAccount") {
              return yield* new AccountRefused({ detail: choice.reason });
            }
            const chosen = accounts.find((entry) => entry.id === choice.id)!;
            return [
              chosen,
              {
                ...state,
                placements: {
                  ...state.placements,
                  [threadId]: { accountId: chosen.id, pinned: false },
                },
              },
            ] as const;
          }),
        );
        const token = yield* tokenOf(account);
        if (account.kind === "signedIn" || token !== null) return { accountId: account.id, token };
        yield* update((state) =>
          Effect.succeed([
            undefined,
            setMeter(state, account.id, (meter) => ({ ...meter, status: "needsSignIn" })),
          ] as const),
        );
        if (attempt >= 8)
          return yield* new AccountRefused({ detail: `${account.label} has no token in Keychain` });
      }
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
            placements: { ...state.placements, [threadId]: { accountId, pinned: true } },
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
      yield* update((state) =>
        Effect.succeed([
          undefined,
          setMeter(state, accountId, (meter) => ({ ...meter, status: "needsSignIn" as const })),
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
          const state = input.limitHit
            ? setMeter(before, placement.accountId, (meter) =>
                meter.status === "usable" || meter.status === "low"
                  ? { ...meter, status: "dry" }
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
                    [input.threadId]: { accountId: plan.relocation.to, pinned: false },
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
