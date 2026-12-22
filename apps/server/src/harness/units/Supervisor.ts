import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { ACCOUNTS_DRY_TOPIC, CLAUDE_UNREACHABLE_TOPIC } from "@t3tools/contracts/harnessWaiting";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { AccountRouter } from "../accounts/AccountRouter.ts";
import {
  CONTINUE_AFTER_LIMIT,
  HANDOFF_REQUEST,
  resumePrompt,
  smokeRunBlocks,
  smokeStep,
  transcriptPath,
  type SmokeStep,
} from "../accounts/rollover.ts";
import { refusedBy } from "../accounts/meter.ts";
import { canRelocate, type SessionNeeds } from "../accounts/router.ts";
import type { UnitEnd } from "./board.ts";
import { ClaudeReach } from "./ClaudeReach.ts";
import { type CutRun, CutRuns } from "./CutRuns.ts";
import { HarnessEngine, pushNoticeTopic } from "./HarnessEngine.ts";
import { UnitBoard } from "./UnitBoard.ts";

// Ported from the turn-end half of Harness `supervisor.rs` (U4 P2): rate-limit events feed the
// meters, auth failures mark the account, and each settled turn may move the thread to another
// account (continuing a cut turn) or roll it over to a fresh session. Only waits, for an account
// or for Claude to be reachable, survive a restart; the router keeps them.

const HANDOFF_TIMEOUT = Duration.minutes(10);
const LONGEST_NAP_SECONDS = 60;
/** A failed handoff is tried again only once the context has grown by this much. */
const RETRY_AFTER_GROWTH = 0.05;
/** A rolled-over session rolls again only this far above its own first reading. */
const FRESH_GROWTH = 0.1;
const CHAIN_CAP = 3;
const CHAIN_WINDOW_MS = 30 * 60 * 1000;

/** How long a thread cut off once, twice, ... in a row holds off; past the last it gives up. */
const CUT_HOLD_MINUTES = [0, 2, 5, 15, 30];
/**
 * A turn that ran this long before it lost Claude made progress: its cut counts as a first one.
 * Longer than the 5 minutes the CLI gives a reply that went silent, which is no work.
 */
const PROGRESS_MS = 10 * 60 * 1000;
const CHECK_EVERY = Duration.seconds(30);
/** After this many checks without an answer they slow down. */
const QUICK_CHECKS = 20;
const SLOW_CHECK_EVERY = Duration.minutes(2);
/** Threads that go on together would reach Claude, and the disk, all at once. */
const CONTINUE_GAP = Duration.seconds(3);

interface Thread {
  accountId: string | null;
  refused: boolean;
  turn: number;
  prompts: Set<string>;
  smoke: { readonly step: SmokeStep; readonly requestId: string; readonly turn: number } | null;
  busy: boolean;
  handoff: Deferred.Deferred<string, string> | null;
  rolledFrom: string | null;
  rolledInto: string | null;
  rolledAt: number | null;
  baseline: number | null;
  failedAt: number | null;
  heldNoted: boolean;
  /** The run that waits for Claude to be reachable, and when it may go on. */
  cut: (CutRun & { readonly notBefore: number }) | null;
  /** Times in a row Claude was lost without progress in between. */
  cuts: number;
}

export interface TurnSettled {
  readonly threadId: string;
  readonly needs: SessionNeeds;
  readonly isError: boolean;
  readonly result: string | null;
  /** Context fill 0..1 from `contextFill`, null when the turn reported none. */
  readonly fill: number | null;
  readonly backgroundWork: boolean;
  readonly claudeSessionId: string | null;
  readonly cwd: string | null;
  /** The SDK reported `authentication_failed` in this turn. */
  readonly authFailed: boolean;
  /** The SDK refused the turn for a limit: a rejected rate-limit event or a `rate_limit` error. */
  readonly limitRefused: boolean;
  /** `onClaudeUnreachable` took the turn: the thread waits for Claude and goes on from there. */
  readonly waitsForClaude: boolean;
  /** The ticket's main session (attended or not); only it rolls over. */
  readonly mainSession: boolean;
}

/** A turn that ended because Claude could not be reached. */
export interface ClaudeUnreachable extends CutRun {
  readonly needs: SessionNeeds;
  /** How long the turn ran before it lost Claude. */
  readonly workedMs: number;
  /** The session's environment: it may name another API host or a proxy. */
  readonly environment: NodeJS.ProcessEnv;
}

export class HarnessSupervisor extends Context.Service<
  HarnessSupervisor,
  {
    /** The account the thread's query was just placed on. */
    readonly onQueryPlaced: (input: {
      readonly threadId: string;
      readonly accountId: string;
    }) => Effect.Effect<void>;
    readonly onRateLimitEvent: (input: {
      readonly threadId: string;
      readonly info: SDKRateLimitInfo;
    }) => Effect.Effect<void>;
    readonly onAuthFailure: (input: { readonly threadId: string }) => Effect.Effect<void>;
    readonly onPrompt: (input: {
      readonly threadId: string;
      readonly requestId: string;
      /** The question as text; a `smoke-step <run> <n>/<N>` in it marks a smoke run. */
      readonly text: string;
    }) => Effect.Effect<void>;
    readonly onPromptClosed: (input: {
      readonly threadId: string;
      readonly requestId: string;
    }) => Effect.Effect<void>;
    /**
     * Whether the thread now waits and goes on by itself once Claude can be reached. Asked before
     * the turn's failure is told to anyone.
     */
    readonly onClaudeUnreachable: (input: ClaudeUnreachable) => Effect.Effect<boolean>;
    readonly onTurnSettled: (input: TurnSettled) => Effect.Effect<void>;
    readonly onUnitEnded: (input: {
      readonly unitId: string;
      readonly end: UnitEnd;
      readonly report: string | null;
      readonly threadId?: string | null;
    }) => Effect.Effect<void>;
    /** Waits for every move, wait and rollover in flight. */
    readonly idle: Effect.Effect<void>;
  }
>()("t3/harness/units/Supervisor/HarnessSupervisor") {}

const make = Effect.gen(function* () {
  const router = yield* AccountRouter;
  const engine = yield* HarnessEngine;
  const board = yield* UnitBoard;
  const reach = yield* ClaudeReach;
  const home = yield* HostProcess.HomeDirectory;
  const work = yield* FiberSet.make<void, never>();
  const threads = new Map<string, Thread>();

  const thread = (id: string): Thread => {
    let found = threads.get(id);
    if (found === undefined) {
      found = {
        accountId: null,
        refused: false,
        turn: 0,
        prompts: new Set(),
        smoke: null,
        busy: false,
        handoff: null,
        rolledFrom: null,
        rolledInto: null,
        rolledAt: null,
        baseline: null,
        failedAt: null,
        heldNoted: false,
        cut: null,
        cuts: 0,
      };
      threads.set(id, found);
    }
    return found;
  };

  const quietly = <E>(what: string, effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.catchCause((cause) => Effect.logError(`Resolver supervisor: ${what}`, cause)),
    );

  const background = <E>(what: string, effect: Effect.Effect<void, E>) =>
    FiberSet.run(work)(quietly(what, effect)).pipe(Effect.asVoid);

  const continueOn = (threadId: string) =>
    engine.sendMessage({ threadId, text: CONTINUE_AFTER_LIMIT, kind: "continueAfterLimit" });

  const dryTopic = (threadId: string) => `${ACCOUNTS_DRY_TOPIC}${threadId}`;

  /**
   * Every account is out: the thread continues by itself once one has room again. The router
   * keeps the wait, so a restart resumes it, and it chooses as placing would (reserved tickets
   * included).
   */
  const waitForAccount = Effect.fn("HarnessSupervisor.waitForAccount")(function* (
    threadId: string,
    needs: SessionNeeds,
  ) {
    // One wait per thread: a run refused for a limit came after any that lost Claude.
    thread(threadId).cut = null;
    yield* router.setWaiting(threadId, needs);
    let told = false;
    while (true) {
      // An archived or deleted thread gave up its wait, and a cut run waits its own way.
      const wait = (yield* router.waits())[threadId];
      if (wait === undefined || wait.cut !== undefined) {
        yield* engine.withdrawOwnerNotice(dryTopic(threadId));
        return;
      }
      const choice = yield* router.chooseFor(needs);
      if (choice._tag !== "Wait") {
        // Continue first: if that fails, the wait stays and a restart tries again.
        if (choice._tag === "Account") yield* continueOn(threadId);
        yield* router.setWaiting(threadId, null);
        yield* engine.withdrawOwnerNotice(dryTopic(threadId));
        return;
      }
      if (!told) {
        told = true;
        yield* engine.notifyOwner({
          topic: dryTopic(threadId),
          title: "Every account is out of room",
          body: "A session waits and continues by itself when an account has room again. Nothing is lost; add or sign in an account to go on sooner.",
          threadId,
        });
      }
      const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      const nap =
        choice.until === null
          ? LONGEST_NAP_SECONDS
          : Math.min(Math.max(choice.until - now + 1, 1), LONGEST_NAP_SECONDS);
      yield* Effect.sleep(Duration.seconds(nap));
    }
  });

  let reachEnvironment: NodeJS.ProcessEnv = yield* HostProcess.Environment;
  let watchingReach = false;

  const waitsForClaude = () =>
    [...threads.values()].flatMap((state) =>
      state.cut === null ? [] : [{ state, cut: state.cut }],
    );

  /** The wait is over; `cut` may have been replaced by a newer one while the caller looked. */
  const endCut = Effect.fn("HarnessSupervisor.endCut")(function* (
    state: Thread,
    cut: NonNullable<Thread["cut"]>,
  ) {
    if (state.cut !== cut) return;
    state.cut = null;
    yield* router.setWaiting(cut.threadId, null);
    yield* engine.releaseCut(cut);
  });

  const standingOf = (cut: CutRun) =>
    engine
      .cutStanding(cut)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Resolver supervisor: cut run unreadable", cause).pipe(
            Effect.as("held" as const),
          ),
        ),
      );

  /** One watch for every cut thread: it ends with the last of them. */
  const watchReach = Effect.fn("HarnessSupervisor.watchReach")(function* () {
    let unanswered = 0;
    // A notice from before a restart may still be up.
    let noticed = true;
    const withdrawNotice = Effect.suspend(() => {
      if (!noticed) return Effect.void;
      noticed = false;
      return quietly(
        "withdrawing the outage notice",
        engine.withdrawOwnerNotice(CLAUDE_UNREACHABLE_TOPIC),
      );
    });
    while (true) {
      yield* Effect.sleep(unanswered < QUICK_CHECKS ? CHECK_EVERY : SLOW_CHECK_EVERY);
      const now = yield* Clock.currentTimeMillis;
      const ready: Array<ReturnType<typeof waitsForClaude>[number]> = [];
      for (const { state, cut } of waitsForClaude()) {
        const standing = yield* standingOf(cut);
        if (standing === "over") {
          state.cuts = 0;
          yield* quietly("letting a cut run go", endCut(state, cut));
        } else if (standing === "ready" && cut.notBefore <= now) ready.push({ state, cut });
      }
      if (ready.length > 0) {
        const answers = yield* reach
          .answers(reachEnvironment)
          .pipe(Effect.catchCause(() => Effect.succeed(false)));
        if (answers) {
          unanswered = 0;
          yield* withdrawNotice;
          for (const { state, cut } of ready) {
            // Looked at again: the ones before it took their time, and the owner may have acted.
            if ((yield* standingOf(cut)) !== "ready") continue;
            // Continue first: if that fails, the wait stays and the next check tries again.
            yield* quietly(
              "continuing a cut run",
              engine.continueCut(cut).pipe(Effect.andThen(endCut(state, cut))),
            );
            yield* Effect.sleep(CONTINUE_GAP);
          }
        } else if (unanswered++ === 0) {
          noticed = true;
          yield* quietly(
            "telling that Claude is out of reach",
            engine.notifyOwner({
              topic: CLAUDE_UNREACHABLE_TOPIC,
              title: "No connection to Claude",
              body: "The sessions it cut off wait and continue by themselves once Claude can be reached again. Nothing is lost and there is nothing to do.",
              threadId: null,
            }),
          );
        }
      }
      if (waitsForClaude().length > 0) continue;
      yield* withdrawNotice;
      if (waitsForClaude().length > 0) continue;
      watchingReach = false;
      return;
    }
  });

  const waitForClaude = Effect.fn("HarnessSupervisor.waitForClaude")(function* (
    run: CutRun,
    tries: number,
  ) {
    const state = thread(run.threadId);
    state.cuts = tries;
    state.cut = {
      threadId: run.threadId,
      runId: run.runId,
      notBefore: (yield* Clock.currentTimeMillis) + (CUT_HOLD_MINUTES[tries - 1] ?? 0) * 60 * 1000,
    };
    if (watchingReach) return;
    watchingReach = true;
    yield* background("waiting for Claude", watchReach());
  });

  const chainLength = (id: string, now: number) => {
    let links = 0;
    for (let at = threads.get(id); at?.rolledFrom != null; at = threads.get(at.rolledFrom)) {
      if (at.rolledAt !== null && now - at.rolledAt < CHAIN_WINDOW_MS) links++;
    }
    return links;
  };

  const rootOf = (id: string) => {
    let root = id;
    for (let at = threads.get(id); at?.rolledFrom != null; at = threads.get(at.rolledFrom)) {
      root = at.rolledFrom;
    }
    return root;
  };

  const mayRollOver = Effect.fn("HarnessSupervisor.mayRollOver")(function* (
    id: string,
    state: Thread,
    fill: number,
    now: number,
  ) {
    if (state.rolledInto !== null) return false;
    if (state.smoke !== null) {
      const { step, requestId, turn } = state.smoke;
      if (
        smokeRunBlocks({ step, open: state.prompts.has(requestId), thisTurn: turn === state.turn })
      ) {
        return false;
      }
    }
    if (state.failedAt !== null && fill < state.failedAt + RETRY_AFTER_GROWTH) return false;
    if (state.rolledFrom !== null && fill < (state.baseline ?? fill) + FRESH_GROWTH) return false;
    if (chainLength(id, now) < CHAIN_CAP) return true;
    if (state.heldNoted) return false;
    state.heldNoted = true;
    yield* engine
      .notifyOwner({
        topic: `rollover_held:${rootOf(id)}`,
        title: "Context rollover stopped",
        body: `This chain of sessions already rolled over ${CHAIN_CAP} times in the last 30 minutes, so the session keeps working where it is.`,
        threadId: id,
      })
      .pipe(Effect.ignore);
    return false;
  });

  /** The old session writes a handoff; a fresh one continues from it and the old one stops. */
  const rollOver = Effect.fn("HarnessSupervisor.rollOver")(
    function* (
      id: string,
      input: TurnSettled,
      fill: number,
      handoff: Deferred.Deferred<string, string>,
    ) {
      const state = thread(id);
      yield* engine.sendMessage({ threadId: id, text: HANDOFF_REQUEST, kind: "handoffRequest" });
      const text = yield* Deferred.await(handoff).pipe(
        Effect.timeoutOrElse({
          duration: HANDOFF_TIMEOUT,
          orElse: () => Effect.fail("The session did not write a handoff in time."),
        }),
      );
      const prompt = resumePrompt({
        oldSession: id,
        claudeSessionId: input.claudeSessionId ?? "unknown",
        transcript:
          input.claudeSessionId === null || input.cwd === null
            ? null
            : transcriptPath(home, input.cwd, input.claudeSessionId),
        ticket: input.needs.ticketCode,
        handoff: text,
      });
      const into = yield* engine.startRolledThread({ fromThreadId: id, prompt });
      state.rolledInto = into;
      const fresh = thread(into);
      fresh.rolledFrom = id;
      fresh.rolledAt = yield* Clock.currentTimeMillis;
      yield* engine.stopThread(id);
    },
    (effect, id, _input, fill) =>
      effect.pipe(
        Effect.catch((reason) =>
          Effect.gen(function* () {
            thread(id).failedAt = fill;
            yield* Effect.logWarning("Resolver rollover failed", {
              threadId: id,
              reason: typeof reason === "string" ? reason : reason.message,
            });
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            const state = thread(id);
            state.handoff = null;
            state.busy = false;
          }),
        ),
      ),
  );

  const settle = Effect.fn("HarnessSupervisor.settle")(function* (input: TurnSettled) {
    const state = thread(input.threadId);
    // The handoff turn answers the rollover that asked for it; it is not planned itself.
    if (state.handoff !== null) {
      const text = input.result?.trim() ?? "";
      yield* input.isError || text === ""
        ? Deferred.fail(
            state.handoff,
            input.isError ? `The handoff turn failed: ${text}` : "The session wrote no handoff.",
          )
        : Deferred.succeed(state.handoff, text);
      return;
    }
    // It goes on under the same account and context; neither moves while it waits.
    if (input.waitsForClaude) return;
    state.cuts = 0;
    if (state.accountId !== null) {
      if (input.authFailed) yield* router.markNeedsSignIn(state.accountId);
      else if (!input.isError) yield* router.markSignedIn(state.accountId);
    }
    const limitHit = input.isError && (state.refused || input.limitRefused);
    state.refused = false;
    // The router knows what the shell does not: an inherited ticket, an unattended run.
    const needs = yield* router.resolveNeeds(input.threadId, input.needs);
    if (state.rolledFrom !== null && state.baseline === null && input.fill !== null) {
      state.baseline = input.fill;
    }
    const free = canRelocate({
      idle: true,
      openPrompts: state.prompts.size > 0,
      // A turn cut by a limit has no work left to protect.
      backgroundWork: input.backgroundWork && !limitHit,
      busy: state.busy,
    });
    if (!free) return;
    const plan = yield* router.settleTurn({
      threadId: input.threadId,
      needs,
      limitHit,
      fill: input.fill,
    });
    const now = yield* Clock.currentTimeMillis;
    const relocation = plan.relocation;
    if (relocation?._tag === "Wait") {
      state.busy = true;
      return yield* background(
        "waiting for an account",
        waitForAccount(input.threadId, needs).pipe(
          Effect.ensuring(Effect.sync(() => void (state.busy = false))),
        ),
      );
    }
    // The move changed the placement; reopening the query puts the thread under the new token.
    if (relocation?._tag === "Move") {
      const reopen = engine.reopenSession(input.threadId);
      if (relocation.continuation) {
        return yield* background(
          "continuing after a limit",
          reopen.pipe(Effect.andThen(continueOn(input.threadId))),
        );
      }
      yield* background("moving to a roomier account", reopen);
    }
    // Only a ticket's main session rolls over, night runs included; units end on their own.
    if (
      input.mainSession &&
      plan.rollover !== null &&
      (yield* mayRollOver(input.threadId, state, plan.rollover, now))
    ) {
      // Set before the request goes out, so the turn that answers it always finds it.
      state.busy = true;
      state.handoff = yield* Deferred.make<string, string>();
      yield* background(
        "rolling over",
        rollOver(input.threadId, { ...input, needs }, plan.rollover, state.handoff),
      );
    }
  });

  // Waits a restart cut short continue where they were.
  for (const [threadId, needs] of Object.entries(
    yield* router
      .waits()
      .pipe(
        Effect.catch((error) =>
          Effect.logError("Resolver supervisor: waits unreadable", { error }).pipe(Effect.as({})),
        ),
      ),
  )) {
    if (needs.cut !== undefined) {
      yield* waitForClaude({ threadId, runId: needs.cut.runId }, needs.cut.tries);
      continue;
    }
    const state = thread(threadId);
    state.busy = true;
    yield* background(
      "waiting for an account",
      waitForAccount(threadId, needs).pipe(
        Effect.ensuring(Effect.sync(() => void (state.busy = false))),
      ),
    );
  }

  const cutRuns = CutRuns.of({
    waits: (run) => threads.get(run.threadId)?.cut?.runId === run.runId,
  });
  const supervisor = HarnessSupervisor.of({
    onQueryPlaced: Effect.fn("HarnessSupervisor.onQueryPlaced")(function* (input) {
      yield* Effect.sync(() => {
        thread(input.threadId).accountId = input.accountId;
      });
    }),

    onRateLimitEvent: Effect.fn("HarnessSupervisor.onRateLimitEvent")(function* (input) {
      const state = thread(input.threadId);
      // A warning or paid overage lets the turn through; only a refusal cuts it.
      if (refusedBy(input.info)) state.refused = true;
      if (state.accountId !== null) {
        yield* quietly(
          "recording a rate limit",
          router.recordRateLimit(state.accountId, input.info),
        );
      }
    }),

    onAuthFailure: Effect.fn("HarnessSupervisor.onAuthFailure")(function* (input) {
      const accountId = thread(input.threadId).accountId;
      if (accountId !== null) yield* quietly("marking sign-in", router.markNeedsSignIn(accountId));
    }),

    onPrompt: Effect.fn("HarnessSupervisor.onPrompt")(function* (input) {
      yield* Effect.sync(() => {
        const state = thread(input.threadId);
        state.prompts.add(input.requestId);
        const step = smokeStep(input.text);
        if (step !== null) state.smoke = { step, requestId: input.requestId, turn: state.turn };
      });
      const handoff = thread(input.threadId).handoff;
      if (handoff !== null) {
        yield* Deferred.fail(
          handoff,
          "The session asked a question instead of writing the handoff.",
        );
      }
    }),

    onPromptClosed: Effect.fn("HarnessSupervisor.onPromptClosed")(function* (input) {
      yield* Effect.sync(() => thread(input.threadId).prompts.delete(input.requestId));
    }),

    onClaudeUnreachable: Effect.fn("HarnessSupervisor.onClaudeUnreachable")(
      function* (input) {
        const state = thread(input.threadId);
        // The turn before the handoff was done, so nothing waits to go on; a rollover is tried again.
        if (state.handoff !== null) return false;
        reachEnvironment = input.environment;
        // A run cut while another still waited is not one this wait started.
        const tries = state.cut !== null || input.workedMs >= PROGRESS_MS ? 1 : state.cuts + 1;
        if (tries > CUT_HOLD_MINUTES.length) {
          yield* engine.notifyOwner({
            topic: pushNoticeTopic(input.threadId),
            title: "A session no longer continues by itself",
            body: `It lost Claude ${tries} times in a row right after it continued. Write in it to go on.`,
            threadId: input.threadId,
          });
          return false;
        }
        yield* router.setWaiting(input.threadId, input.needs, { runId: input.runId, tries });
        yield* waitForClaude(input, tries);
        return true;
      },
      Effect.catchCause((cause) =>
        Effect.logError("Resolver supervisor: waiting for Claude", cause).pipe(Effect.as(false)),
      ),
    ),

    onTurnSettled: Effect.fn("HarnessSupervisor.onTurnSettled")(function* (input) {
      yield* quietly("settling a turn", settle(input)).pipe(
        Effect.ensuring(Effect.sync(() => void thread(input.threadId).turn++)),
      );
    }),

    onUnitEnded: Effect.fn("HarnessSupervisor.onUnitEnded")(function* (input) {
      yield* quietly(
        "ending a unit",
        board.ended({
          id: input.unitId,
          end: input.end,
          report: input.report,
          threadId: input.threadId ?? null,
        }),
      );
    }),

    idle: FiberSet.awaitEmpty(work),
  });
  return Context.make(HarnessSupervisor, supervisor).pipe(Context.add(CutRuns, cutRuns));
});

export const layer = Layer.effectContext(make);

/** False without a supervisor: the turn ends as any other failed one. */
export const onClaudeUnreachable = (input: ClaudeUnreachable) =>
  Effect.serviceOption(HarnessSupervisor).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: (supervisor) => supervisor.onClaudeUnreachable(input),
      }),
    ),
  );

// The hooks the Claude adapter and the orchestrator call. Without a supervisor they do nothing,
// and they never fail the caller.
const withSupervisor =
  <I>(run: (supervisor: HarnessSupervisor["Service"], input: I) => Effect.Effect<void>) =>
  (input: I) =>
    Effect.serviceOption(HarnessSupervisor).pipe(
      Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: (s) => run(s, input) })),
    );

export const onQueryPlaced = withSupervisor((s, input: { threadId: string; accountId: string }) =>
  s.onQueryPlaced(input),
);
export const onRateLimitEvent = withSupervisor(
  (s, input: { threadId: string; info: SDKRateLimitInfo }) => s.onRateLimitEvent(input),
);
/** @public Called by the Claude adapter once WIRE P6 lands. */
export const onAuthFailure = withSupervisor((s, input: { threadId: string }) =>
  s.onAuthFailure(input),
);
export const onPrompt = withSupervisor(
  (s, input: { threadId: string; requestId: string; text: string }) => s.onPrompt(input),
);
export const onPromptClosed = withSupervisor((s, input: { threadId: string; requestId: string }) =>
  s.onPromptClosed(input),
);
export const onTurnSettled = withSupervisor((s, input: TurnSettled) => s.onTurnSettled(input));
export const onUnitEnded = withSupervisor(
  (s, input: { unitId: string; end: UnitEnd; report: string | null; threadId?: string | null }) =>
    s.onUnitEnded(input),
);
