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
import * as Schedule from "effect/Schedule";

import { AccountRouter, type Wait } from "../accounts/AccountRouter.ts";
import {
  HANDOFF_REQUEST,
  resumePrompt,
  smokeRunBlocks,
  smokeStep,
  transcriptPath,
  type SmokeStep,
} from "../accounts/rollover.ts";
import { refusedBy } from "../accounts/meter.ts";
import { chromeAnswer, canRelocate, type SessionNeeds } from "../accounts/router.ts";
import type { UnitEnd } from "./board.ts";
import { ClaudeReach } from "./ClaudeReach.ts";
import { type CutReason, type CutRun, CutRuns } from "./CutRuns.ts";
import { HarnessEngine, pushNoticeTopic } from "./HarnessEngine.ts";
import { UnitBoard } from "./UnitBoard.ts";

// Ported from Harness `supervisor.rs`: rate-limit events feed the meters, auth failures mark the
// account, and a settled turn may move its thread to another account or a fresh session. A turn
// cut off by a limit or an outage leaves its run on hold, without a result until the thread goes
// on; only these waits survive a restart, and the router keeps them.

const HANDOFF_TIMEOUT = Duration.minutes(10);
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
/** How soon to look again at a run whose failure is still being written. */
const ENDING_EVERY = Duration.seconds(1);
/** Looks at a chat on a wrong account before a turn that runs on there is cut. */
const CLOSE_LOOKS = 10;
/** How long a wait nothing on screen explains stays quiet before the owner is told. */
const STUCK_MS = 10 * 60 * 1000;
/** Why a wait is stuck and what the owner can do; Resolver goes on trying meanwhile. */
const STUCK = {
  ending: "Its last turn was cut off but has not ended. Press Stop in it, then write in it.",
  chat: "Resolver cannot read its last turn. Write in it to go on, or restart Resolver.",
  accounts: "Resolver cannot read the accounts. Check them in Settings, or restart Resolver.",
  start: "Resolver cannot start its next turn. Write in it to go on, or restart Resolver.",
} as const;

/** A cut run on hold, and what its thread needs to go on. */
interface Cut extends CutRun {
  readonly reason: CutReason;
  readonly needs: SessionNeeds;
  readonly notBefore: number;
  /** The owner was told that no account has room for it. */
  dryTold: boolean;
  /** Its next turn is being started right now, or the last try to start it failed. */
  start: "idle" | "going" | "failed";
  /** Since when it is stuck, and whether the owner was told; once per wait. */
  stuckSince: number | null;
  stuckTold: boolean;
  /** Its stuck notice may be up: sent in this wait, or by a server that went away since. */
  stuckNoticed: boolean;
}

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
  /** The thread's one wait. */
  cut: Cut | null;
  /** Times in a row Claude was lost without progress in between. */
  cuts: number;
  /** Times in a row an account that had refused it refused again, and the accounts that did. */
  refusals: number;
  readonly refusedOn: Set<string>;
}

export interface ChromeToolResult {
  readonly threadId: string;
  readonly tool: string;
  readonly output: string;
  readonly isError: boolean;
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
  /** `onTurnFailed` took the turn: its thread waits and goes on from there. */
  readonly waits: boolean;
  /** The ticket's main session (attended or not); only it rolls over. */
  readonly mainSession: boolean;
}

export interface TurnFailed extends CutRun {
  readonly needs: SessionNeeds;
  /** Claude could not be reached: no connection, or its API failed. */
  readonly unreachable: boolean;
  /** The SDK refused the turn for a limit: a rejected rate-limit event or a `rate_limit` error. */
  readonly limitRefused: boolean;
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
    /** A tool of Claude in Chrome answered in the thread. */
    readonly onChromeTool: (input: ChromeToolResult) => Effect.Effect<void>;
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
     * Whether the thread waits now and goes on by itself. Asked before the turn's failure is told
     * to anyone.
     */
    readonly onTurnFailed: (input: TurnFailed) => Effect.Effect<boolean>;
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
        refusals: 0,
        refusedOn: new Set(),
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

  const dryTopic = (threadId: string) => `${ACCOUNTS_DRY_TOPIC}${threadId}`;
  const stuckTopic = (threadId: string) => `cut_stuck:${threadId}`;

  /** The thread made progress or is the owner's again: its next cut is a first one. */
  const startCounts = (state: Thread) => {
    state.cuts = 0;
    state.refusals = 0;
    state.refusedOn.clear();
  };

  let reachEnvironment: NodeJS.ProcessEnv = yield* HostProcess.Environment;
  let watching = false;

  const heldCuts = () =>
    [...threads.values()].flatMap((state) =>
      state.cut === null ? [] : [{ state, cut: state.cut }],
    );

  const tellDry = (cut: Cut) => {
    if (cut.dryTold) return Effect.void;
    cut.dryTold = true;
    return quietly(
      "telling that every account is out",
      engine.notifyOwner({
        topic: dryTopic(cut.threadId),
        title: "Every account is out of room",
        body: "A session waits and continues by itself when an account has room again. Nothing is lost; add or sign in an account to go on sooner.",
        threadId: cut.threadId,
      }),
    );
  };

  const tellStopped = (threadId: string, body: string) =>
    engine.notifyOwner({
      topic: pushNoticeTopic(threadId),
      title: "A session no longer continues by itself",
      body,
      threadId,
    });

  const tellStuck = (threadId: string, why: string) =>
    engine.notifyOwner({
      topic: stuckTopic(threadId),
      title: "A session is stuck waiting",
      body: why,
      threadId,
      nameChat: true,
    });

  /** `why` is null while the wait is one the owner can see the reason for. */
  const noteStuck = Effect.fn("HarnessSupervisor.noteStuck")(function* (
    cut: Cut,
    now: number,
    why: string | null,
  ) {
    if (why === null) {
      cut.stuckSince = null;
      if (!cut.stuckNoticed) return;
      yield* engine.withdrawOwnerNotice(stuckTopic(cut.threadId));
      cut.stuckNoticed = false;
      return;
    }
    cut.stuckSince ??= now;
    if (cut.stuckTold || now - cut.stuckSince < STUCK_MS) return;
    yield* tellStuck(cut.threadId, why);
    cut.stuckTold = true;
    cut.stuckNoticed = true;
  });

  /**
   * The wait is over; `cut` may have been replaced by a newer one while the caller looked. Each
   * step runs whatever became of the one before, so a coordinator always hears the outcome.
   */
  const endCut = Effect.fn("HarnessSupervisor.endCut")(function* (state: Thread, cut: Cut) {
    if (state.cut !== cut) return;
    state.cut = null;
    yield* quietly("clearing a wait", router.setWaiting(cut.threadId, null));
    // Asked every time: the notice may be from before a restart.
    yield* quietly(
      "withdrawing an account notice",
      engine.withdrawOwnerNotice(dryTopic(cut.threadId)),
    );
    yield* quietly(
      "withdrawing a stuck notice",
      engine.withdrawOwnerNotice(stuckTopic(cut.threadId)),
    );
    yield* quietly("reporting a cut run", engine.releaseCut(cut));
  });

  const letGo = Effect.fn("HarnessSupervisor.letGo")(function* (state: Thread, cut: Cut) {
    if (state.cut === cut) startCounts(state);
    yield* endCut(state, cut);
  });

  /** Let go without the owner's doing: the chat still says that it waits, so they are told. */
  const giveUp = Effect.fn("HarnessSupervisor.giveUp")(function* (state: Thread, cut: Cut) {
    if (state.cut !== cut) return;
    yield* letGo(state, cut);
    yield* quietly(
      "telling that a session no longer waits",
      tellStopped(
        cut.threadId,
        "No account may run it now. Check the accounts, then write in it to go on.",
      ),
    );
  });

  const goOn = Effect.fn("HarnessSupervisor.goOn")(function* (state: Thread, cut: Cut) {
    // Reopening the session again would close the turn that is just starting in it.
    if (cut.start === "going") return;
    cut.start = "going";
    yield* Effect.gen(function* () {
      // The next turn opens under the account that has room now.
      if (cut.reason === "limit" || cut.dryTold) yield* engine.reopenSession(cut.threadId);
      // Continue first: if that fails, the wait stays and the next look tries again.
      yield* engine.continueCut(cut, cut.reason);
    }).pipe(Effect.onError(() => Effect.sync(() => void (cut.start = "failed"))));
    yield* endCut(state, cut);
  });

  /** Where the run stands; null when unreadable. */
  const standingOf = (cut: CutRun) =>
    engine
      .cutStanding(cut)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Resolver supervisor: cut run unreadable", cause).pipe(Effect.as(null)),
        ),
      );

  /** Where the thread could run now, under the rules for placing it; null when unreadable. */
  const roomFor = (cut: Cut) =>
    router
      .chooseFor({ threadId: cut.threadId, needs: cut.needs })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Resolver supervisor: accounts unreadable", cause).pipe(
            Effect.as(null),
          ),
        ),
      );

  /**
   * One watch for every run on hold; it ends with the last of them. A run goes on when its thread
   * is free to, an account has room for it and Claude answers, whatever cut it off.
   */
  const watchCuts = Effect.fn("HarnessSupervisor.watchCuts")(function* () {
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
      const ready: Array<ReturnType<typeof heldCuts>[number]> = [];
      for (const { state, cut } of heldCuts()) {
        const standing = cut.start === "going" ? "going" : yield* standingOf(cut);
        if (standing === "over") {
          yield* letGo(state, cut);
          continue;
        }
        const room = standing === "ready" && cut.notBefore <= now ? yield* roomFor(cut) : undefined;
        // It may have gone on or been replaced while this looked.
        if (state.cut !== cut) continue;
        const cannotStart =
          cut.start === "going" || (cut.start === "failed" && room?._tag === "Account");
        const why =
          standing === "ending"
            ? STUCK.ending
            : standing === null
              ? STUCK.chat
              : room === null
                ? STUCK.accounts
                : cannotStart
                  ? STUCK.start
                  : null;
        yield* quietly("telling of a stuck wait", noteStuck(cut, now, why));
        if (room?._tag === "NoEligibleAccount") yield* giveUp(state, cut);
        else if (room?._tag === "Wait") yield* tellDry(cut);
        else if (room?._tag === "Account") ready.push({ state, cut });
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
            if ((yield* standingOf(cut)) !== "ready" || state.cut !== cut) continue;
            yield* quietly("continuing a cut run", goOn(state, cut));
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
      if (heldCuts().length > 0) continue;
      yield* withdrawNotice;
      if (heldCuts().length > 0) continue;
      watching = false;
      return;
    }
  });

  /** Puts the run on hold; a newer run's wait replaces the thread's one before it. */
  const hold = Effect.fn("HarnessSupervisor.hold")(function* (
    run: CutRun,
    needs: SessionNeeds,
    reason: CutReason,
    /** Times in a row, counted apart for each reason; a limit is an answer from Claude. */
    tries: number,
  ) {
    const state = thread(run.threadId);
    state.cuts = reason === "limit" ? 0 : tries;
    if (reason === "limit") state.refusals = tries;
    state.cut = {
      threadId: run.threadId,
      runId: run.runId,
      reason,
      needs,
      notBefore: (yield* Clock.currentTimeMillis) + (CUT_HOLD_MINUTES[tries - 1] ?? 0) * 60 * 1000,
      dryTold: state.cut?.dryTold ?? false,
      start: "idle",
      stuckSince: null,
      stuckTold: false,
      stuckNoticed: true,
    };
    if (watching) return;
    watching = true;
    yield* background("watching cut runs", watchCuts());
  });

  /** A wait stored by an older build, which kept the thread's needs but not its refused run. */
  const adoptWait = Effect.fn("HarnessSupervisor.adoptWait")(function* (
    threadId: string,
    needs: SessionNeeds,
  ) {
    const find = engine.lastFailedRun(threadId);
    const runId = yield* find.pipe(
      Effect.retry({ schedule: Schedule.spaced(CHECK_EVERY), times: QUICK_CHECKS }),
      Effect.catch(() =>
        quietly("telling of a stuck wait", tellStuck(threadId, STUCK.chat)).pipe(
          // oxlint-disable-next-line t3code/no-unbounded-retry -- a stored wait must not be dropped; forked in the service scope, so only shutdown ends it
          Effect.andThen(find.pipe(Effect.retry(Schedule.spaced(SLOW_CHECK_EVERY)))),
          Effect.tap(() =>
            quietly("withdrawing a stuck notice", engine.withdrawOwnerNotice(stuckTopic(threadId))),
          ),
        ),
      ),
    );
    // A newer run was cut off meanwhile and waits in its place.
    if (thread(threadId).cut !== null) return;
    if (runId === null) {
      yield* router.setWaiting(threadId, null);
      return yield* engine.withdrawOwnerNotice(dryTopic(threadId));
    }
    yield* hold({ threadId, runId }, needs, "limit", 1);
    yield* router.setWaiting(threadId, needs, { runId, reason: "limit", tries: 1 });
  });

  /** After a turn refused for a limit: on another account at once, or on hold until one has room. */
  const settleLimit = Effect.fn("HarnessSupervisor.settleLimit")(function* (
    state: Thread,
    cut: Cut,
    fill: number | null,
  ) {
    const { relocation } = yield* router.settleTurn({
      threadId: cut.threadId,
      needs: cut.needs,
      limitHit: true,
      fill,
    });
    if (relocation === null) return yield* giveUp(state, cut);
    if (relocation._tag === "Wait") return yield* tellDry(cut);
    // An account that keeps refusing: the watch sends it on when its time has come.
    if (cut.notBefore > (yield* Clock.currentTimeMillis)) return;
    yield* background(
      "continuing after a limit",
      Effect.gen(function* () {
        let standing = yield* standingOf(cut);
        while (standing === "ending" && state.cut === cut && !cut.stuckTold) {
          yield* Effect.sleep(ENDING_EVERY);
          standing = yield* standingOf(cut);
        }
        // Held or over, it is the watch's.
        if (standing === "ready" && state.cut === cut) yield* goOn(state, cut);
      }),
    );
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

  /** The run still counts as active when its turn settles, so its session is asked again. */
  const closeOnceEnded = Effect.fn("HarnessSupervisor.closeOnceEnded")(function* (
    threadId: string,
  ) {
    for (let looks = 0; looks < CLOSE_LOOKS; looks++) {
      if (yield* engine.closeSession({ threadId, force: false })) return;
      yield* Effect.sleep(ENDING_EVERY);
    }
    yield* engine.closeSession({ threadId, force: true });
  });

  const settle = Effect.fn("HarnessSupervisor.settle")(function* (input: TurnSettled) {
    const state = thread(input.threadId);
    // Signed in as someone else meanwhile: nothing moves, rolls over or counts as proof here, and
    // the next turn is refused when it is placed.
    if (state.accountId !== null && !(yield* router.checkLogin(state.accountId))) {
      state.refused = false;
      if (state.handoff !== null) {
        yield* Deferred.fail(state.handoff, "Its account is no longer signed in as confirmed.");
      }
      yield* background("closing a session on a wrong account", closeOnceEnded(input.threadId));
      return;
    }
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
    if (state.rolledFrom !== null && state.baseline === null && input.fill !== null) {
      state.baseline = input.fill;
    }
    state.refused = false;
    // On hold, it goes on in this context: it neither rolls over nor leaves an account with room.
    if (input.waits) {
      if (state.cut?.reason === "limit") yield* settleLimit(state, state.cut, input.fill);
      return;
    }
    startCounts(state);
    if (state.accountId !== null) {
      if (input.authFailed) yield* router.markNeedsSignIn(state.accountId);
      else if (!input.isError) yield* router.markSignedIn(state.accountId);
    }
    // The router knows what the shell does not: an inherited ticket, an unattended run.
    const needs = yield* router.resolveNeeds(input.threadId, input.needs);
    const free = canRelocate({
      idle: true,
      openPrompts: state.prompts.size > 0,
      backgroundWork: input.backgroundWork,
      busy: state.busy,
    });
    if (!free) return;
    const plan = yield* router.settleTurn({
      threadId: input.threadId,
      needs,
      limitHit: false,
      fill: input.fill,
    });
    const now = yield* Clock.currentTimeMillis;
    // The move changed the placement; reopening the query puts the thread under the new token.
    if (plan.relocation?._tag === "Move") {
      yield* background("moving to a roomier account", engine.reopenSession(input.threadId));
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
  for (const [threadId, { cut, ...needs }] of Object.entries(
    yield* router
      .waits()
      .pipe(
        Effect.catch((error) =>
          Effect.logError("Resolver supervisor: waits unreadable", { error }).pipe(
            Effect.as<Readonly<Record<string, Wait>>>({}),
          ),
        ),
      ),
  )) {
    if (cut === undefined) yield* background("finding a waiting run", adoptWait(threadId, needs));
    else yield* hold({ threadId, runId: cut.runId }, needs, cut.reason, cut.tries);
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

    onChromeTool: Effect.fn("HarnessSupervisor.onChromeTool")(function* (input) {
      const { accountId } = thread(input.threadId);
      const seen = chromeAnswer(input);
      if (accountId !== null && seen !== null) {
        yield* quietly("recording a Chrome answer", router.recordChrome(accountId, seen));
      }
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

    onTurnFailed: Effect.fn("HarnessSupervisor.onTurnFailed")(
      function* (input) {
        const state = thread(input.threadId);
        const limit = state.refused || input.limitRefused;
        if (!limit && !input.unreachable) return false;
        // The turn before the handoff was done, so nothing waits to go on; a rollover is tried again.
        if (state.handoff !== null) return false;
        // The router knows what the shell does not: an inherited ticket, an unattended run.
        const needs = yield* router.resolveNeeds(input.threadId, input.needs);
        const wait = Effect.fnUntraced(function* (reason: CutReason, tries: number) {
          // In memory first, so that cleaning up after an older run cannot wipe this one from disk.
          yield* hold(input, needs, reason, tries);
          yield* router
            .setWaiting(input.threadId, needs, { runId: input.runId, reason, tries })
            .pipe(Effect.onError(() => Effect.sync(() => void (state.cut = null))));
          return true;
        });
        reachEnvironment = input.environment;
        // A run cut while another still waited is not one this wait started.
        const replaces = state.cut !== null && state.cut.start !== "going";
        if (replaces || input.workedMs >= PROGRESS_MS) startCounts(state);
        const account = state.accountId ?? "";
        // Going through the accounts is no loop; coming back to one that refused is.
        const again = state.refusals === 0 || state.refusedOn.has(account) ? 1 : 0;
        const tries = limit ? state.refusals + again : state.cuts + 1;
        if (limit) state.refusedOn.add(account);
        if (tries > CUT_HOLD_MINUTES.length) {
          startCounts(state);
          yield* tellStopped(
            input.threadId,
            limit
              ? "Claude refused it for a usage limit again and again, though its account showed room. Write in it to go on."
              : `It lost Claude ${tries} times in a row right after it continued. Write in it to go on.`,
          );
          return false;
        }
        return yield* wait(limit ? "limit" : "unreachable", tries);
      },
      Effect.catchCause((cause) =>
        Effect.logError("Resolver supervisor: putting a cut run on hold", cause).pipe(
          Effect.as(false),
        ),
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
export const onTurnFailed = (input: TurnFailed) =>
  Effect.serviceOption(HarnessSupervisor).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: (supervisor) => supervisor.onTurnFailed(input),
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
export const onChromeTool = withSupervisor((s, input: ChromeToolResult) => s.onChromeTool(input));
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
