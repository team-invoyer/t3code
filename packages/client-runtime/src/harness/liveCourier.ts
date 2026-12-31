import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_LIVE_SIGN_SECONDS,
  HARNESS_LIVE_WS_METHODS as L,
  HarnessLiveError,
  HarnessLiveErrorReason,
  type HarnessLiveJob,
  type HarnessLiveReport,
  type HarnessLiveRun,
} from "@t3tools/contracts/harnessLive";
import type { HarnessTestInput } from "@t3tools/contracts/harnessTests";
import type { HarnessLiveComputer } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";

import * as EnvironmentRegistry from "../connection/registry.ts";
import { errorDisplayMessage } from "../errors/translatable.ts";
import { subscribe } from "../rpc/client.ts";
import { createEnvironmentRpcCommand } from "../state/runtime.ts";
import type { Computer } from "./computers.ts";
import { takesFrom } from "./liveComputer.ts";

// The app on the computer for live work is the only one that reaches both servers: it takes live
// steps from the tickets' computers to its own, and carries back how they went. What may go live
// the ticket's server decides, what may run its own server does; the app decides nothing.

/** A server refused with this reason, or null: it was not reached. */
export class LiveCallError extends Schema.TaggedError<LiveCallError>()("LiveCallError", {
  reason: Schema.NullOr(HarnessLiveErrorReason),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** The servers' calls, `on` one of the tickets' computers or on this one. */
export interface LiveCalls {
  readonly waiting: (
    on: EnvironmentId,
    input: { readonly computer: EnvironmentId },
  ) => Effect.Effect<ReadonlyArray<HarnessTestInput>, LiveCallError>;
  readonly claim: (
    on: EnvironmentId,
    input: HarnessTestInput & { readonly computer: EnvironmentId },
  ) => Effect.Effect<HarnessLiveJob, LiveCallError>;
  readonly report: (
    on: EnvironmentId,
    input: HarnessTestInput & { readonly claim: string; readonly report: HarnessLiveReport },
  ) => Effect.Effect<unknown, LiveCallError>;
  readonly start: (input: {
    readonly from: EnvironmentId;
    readonly job: HarnessLiveJob;
  }) => Effect.Effect<HarnessLiveRun, LiveCallError>;
  readonly told: (input: { readonly claim: string }) => Effect.Effect<unknown, LiveCallError>;
  /** All of this computer's live steps, again after every change. */
  readonly runs: Stream.Stream<ReadonlyArray<HarnessLiveRun>, LiveCallError>;
}

const SIGN = `${HARNESS_LIVE_SIGN_SECONDS} seconds` as const;
/** A sign of life of a running step goes with every third sign that the app is on. */
const WORKING_EVERY = 3;

/** The ticket's server answered, and wants to hear no more about it. */
const isGone = ({ reason }: LiveCallError) =>
  reason === "nothing-waits" || reason === "taken" || reason === "not-found";

/** The connection comes back within seconds, or not soon. A refusal stays one. */
const again = <A>(call: Effect.Effect<A, LiveCallError>) =>
  Effect.retry(call, {
    times: 3,
    schedule: Schedule.spaced("2 seconds"),
    while: ({ reason }) => reason === null,
  });

/** Runs as long as the app does. Every call is safe to make twice, from two windows too. */
export const carryLiveSteps = Effect.fn("LiveCourier.carry")(function* ({
  self,
  others,
  calls,
}: {
  readonly self: EnvironmentId;
  /** The computers whose tickets it takes and that are connected now. */
  readonly others: Effect.Effect<ReadonlyArray<EnvironmentId>>;
  readonly calls: LiveCalls;
}) {
  /** Null while its own server is not reached: then it could start nothing, and is not on. */
  const runs = yield* SubscriptionRef.make<ReadonlyArray<HarnessLiveRun> | null>(null);
  const busy = new Set<string>();
  /** One at a time under each name, without holding up the signs. */
  const once = (name: string, work: Effect.Effect<void, LiveCallError, Scope.Scope>) =>
    Effect.suspend(() => {
      if (busy.has(name)) return Effect.void;
      busy.add(name);
      return work.pipe(
        Effect.catch((error) => Effect.logDebug("A live step was not carried", { name, error })),
        Effect.ensuring(Effect.sync(() => void busy.delete(name))),
        Effect.forkScoped,
        Effect.asVoid,
      );
    });

  const take = Effect.fn("LiveCourier.take")(function* (on: EnvironmentId, at: HarnessTestInput) {
    const job = yield* calls.claim(on, { ...at, computer: self });
    const report = (said: HarnessLiveReport) =>
      calls.report(on, { ...at, claim: job.claim, report: said }).pipe(again);
    // Unheard, it must not run: somebody else may take it, and it would run twice.
    yield* report({ state: "started" });
    yield* calls.start({ from: on, job }).pipe(
      again,
      Effect.asVoid,
      // Only a refusal means that nothing ran. Without an answer the chat may be at work: then its
      // own result says how it went, or the ticket's server that nobody knows.
      Effect.catchIf(
        ({ reason }) => reason !== null,
        ({ message }) => Effect.asVoid(report({ state: "notStarted", note: message })),
      ),
    );
  });

  const tell = Effect.fn("LiveCourier.tell")(function* ({
    ticket,
    run,
    claim,
    from,
    report,
  }: HarnessLiveRun) {
    yield* calls
      .report(from, { ticket, run, claim, report })
      .pipe(Effect.catchIf(isGone, () => Effect.void));
    yield* calls.told({ claim });
  });
  const tellEnded = (known: ReadonlyArray<HarnessLiveRun>) =>
    Effect.forEach(
      known.filter(({ report }) => report.state !== "started"),
      (run) => once(`tell ${run.claim}`, tell(run)),
      { discard: true },
    );

  yield* Effect.forkScoped(
    calls.runs.pipe(
      Stream.runForEach((now) =>
        SubscriptionRef.set(runs, now).pipe(Effect.andThen(tellEnded(now))),
      ),
      Effect.catch((error) => Effect.logDebug("This computer's live steps are unread", { error })),
      Effect.andThen(SubscriptionRef.set(runs, null)),
      Effect.andThen(Effect.sleep(SIGN)),
      Effect.forever,
    ),
  );
  const reached = SubscriptionRef.changes(runs).pipe(
    Stream.filter((known) => known !== null),
    Stream.runHead,
  );

  for (let tick = 0; ; tick += 1) {
    const known = Option.getOrElse(yield* reached, (): ReadonlyArray<HarnessLiveRun> => []);
    yield* tellEnded(known);
    if (tick > 0 && tick % WORKING_EVERY === 0) {
      for (const { ticket, run, claim, from, report } of known) {
        if (report.state !== "started") continue;
        const working = { ticket, run, claim, report: { state: "working" } } as const;
        yield* once(`working ${claim}`, Effect.asVoid(calls.report(from, working)));
      }
    }
    for (const on of yield* others) {
      const ask = calls
        .waiting(on, { computer: self })
        .pipe(
          Effect.flatMap((waiting) =>
            Effect.forEach(
              waiting,
              (at) => once(`take ${on} ${at.ticket} ${at.run}`, take(on, at)),
              { discard: true },
            ),
          ),
        );
      yield* once(`ask ${on}`, ask);
    }
    yield* Effect.sleep(SIGN);
  }
});

const isRefusal = Schema.is(HarnessLiveError);
const callError = (error: unknown) =>
  new LiveCallError({
    reason: isRefusal(error) ? error.reason : null,
    detail: errorDisplayMessage(error) ?? String(error),
  });
const failed = Effect.mapError(callError);

/**
 * Carries live steps while it is mounted. Only for an app that sits beside its own server, such as
 * the desktop app: that server is the computer the owner names for live work.
 */
export function createLiveCourierAtom<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  from: {
    /** What the app's own server has while it is itself the computer for live work, else null. */
    readonly liveAtom: Atom.Atom<HarnessLiveComputer | null>;
    readonly computersAtom: Atom.Atom<ReadonlyArray<Computer>>;
  },
) {
  const label = (tag: string) => `environment-data:${tag}`;
  const waiting = createEnvironmentRpcCommand(runtime, { label: label(L.waiting), tag: L.waiting });
  const claim = createEnvironmentRpcCommand(runtime, { label: label(L.claim), tag: L.claim });
  const report = createEnvironmentRpcCommand(runtime, { label: label(L.report), tag: L.report });
  const start = createEnvironmentRpcCommand(runtime, { label: label(L.start), tag: L.start });
  const told = createEnvironmentRpcCommand(runtime, { label: label(L.told), tag: L.told });
  const selfAtom = Atom.make((get) => get(from.liveAtom)?.environmentId ?? null);
  return runtime
    .atom((get) => {
      const self = get(selfAtom);
      if (self === null) return Effect.never;
      const { registry } = get;
      return Effect.gen(function* () {
        const environments = yield* EnvironmentRegistry.EnvironmentRegistry;
        return yield* carryLiveSteps({
          self,
          others: Effect.sync(() => {
            const live = registry.get(from.liveAtom);
            return registry
              .get(from.computersAtom)
              .flatMap(({ connected, environmentId }) =>
                connected &&
                environmentId !== self &&
                live !== null &&
                takesFrom(live, environmentId)
                  ? [environmentId]
                  : [],
              );
          }),
          calls: {
            waiting: (environmentId, input) =>
              waiting.run(registry, { environmentId, input }).pipe(failed),
            claim: (environmentId, input) =>
              claim.run(registry, { environmentId, input }).pipe(failed),
            report: (environmentId, input) =>
              report.run(registry, { environmentId, input }).pipe(failed),
            start: (input) => start.run(registry, { environmentId: self, input }).pipe(failed),
            told: (input) => told.run(registry, { environmentId: self, input }).pipe(failed),
            runs: environments
              .followStream(self, subscribe(L.runs, {}))
              .pipe(Stream.mapError(callError)),
          },
        });
      });
    })
    .pipe(Atom.withLabel("harness:live-courier"));
}
