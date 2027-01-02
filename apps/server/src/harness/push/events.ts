import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type HarnessChatStep,
  type HarnessNextSteps,
  isLiveStepChat,
} from "@t3tools/contracts/harnessSessions";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../../serverActivation.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { sessionCodeOf, ticketCodeOf } from "../tickets/sessionRule.ts";
import { jsonState } from "../units/jsonState.ts";
import { type OwnerNotice, OwnerNotices } from "../waiting/OwnerNotices.ts";
import { HarnessPush } from "./HarnessPush.ts";
import { isNews, noticeAsks, openNotice, ownerWasIn, type Told, waitOf } from "./waits.ts";

// The one sender of phone alerts. It follows what Waiting on you follows, every chat's next step
// and the owner's notices, and tells the phone once about each chat that keeps waiting.

/** Most questions are answered at the Mac before this is over. */
const DUE = "60 seconds";
/** The Mac counts as in use until this long after the last input. */
const IN_USE_MS = 2 * 60_000;
const HOLD_MS = 15 * 60_000;
const RETRY_MINUTES = [1, 2, 5, 10];
const WATCH_AGAIN = "10 seconds";

const ToldSchema = Schema.Record(
  Schema.String,
  Schema.Struct({ since: Schema.String, asks: Schema.Boolean }),
);

/** `idle` says how many seconds ago this Mac had its last input; null counts as long ago. */
export const layer = <R>(idle: Effect.Effect<number | null, never, R>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const nextSteps = yield* NextSteps;
      const notices = yield* OwnerNotices;
      const push = yield* HarnessPush;
      const idleNow = Effect.provideContext(idle, yield* Effect.context<R>());

      const store = yield* jsonState("harness-push-told.json", ToldSchema, {});
      const told = new Map<string, Told>(
        Object.entries(
          yield* store.read.pipe(
            Effect.catch((error) =>
              Effect.logWarning("Resolver push: told alerts unreadable", { error }).pipe(
                Effect.as({}),
              ),
            ),
          ),
        ),
      );
      const save = store
        .update(() => Effect.succeed([undefined, Object.fromEntries(told)] as const))
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Resolver push: told alerts not stored", { error }),
          ),
        );
      const note = Effect.fnUntraced(function* (id: string, { since, asks }: Told) {
        const before = told.get(id);
        if (before?.since === since && before.asks === asks) return;
        told.set(id, { since, asks });
        yield* save;
      });

      const steps = new Map<string, HarnessChatStep>();
      let asking: ReadonlyArray<OwnerNotice> = [];
      /** Before the steps were read once, a chat without one is not known to be closed. */
      let started = false;

      /** What is about a sub-session leads to its ticket's chat. */
      const chatOf = (id: string) => steps.get(id)?.asksIn ?? id;

      /** What a chat waits on the owner for, with the chat as it is now. */
      const waitNow = Effect.fn("HarnessPush.waitNow")(function* (id: string) {
        const chat = steps.get(id);
        const noticed = asking.filter(
          ({ threadId }) => threadId !== null && chatOf(threadId) === id,
        );
        if (chat === undefined || waitOf(chat, noticed[0]) === null) return null;
        const shell = yield* engine.getThreadShell(ThreadId.make(id));
        if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) return null;
        const about = new Map([[id, shell]]);
        for (const { threadId } of noticed) {
          const own = about.has(threadId!)
            ? null
            : yield* engine.getThreadShell(ThreadId.make(threadId!));
          if (own !== null) about.set(threadId!, own);
        }
        const wait = waitOf(chat, openNotice(noticed, about));
        return wait === null ? null : { wait, shell };
      });

      /**
       * What the owner has yet to hear about a chat after `before`, once they are away from the
       * Mac or `holdMs` are over; null when it no longer waits or they saw it there.
       */
      const unheard = Effect.fnUntraced(function* (
        id: string,
        before: Told | undefined,
        holdMs: number,
      ) {
        const until = (yield* Clock.currentTimeMillis) + holdMs;
        while (true) {
          const found = yield* waitNow(id);
          if (found === null) return null;
          if (!isNews(found.wait, before, found.shell)) {
            // The last alert stands for this wait too. Unless it is noted, the owner's next look at
            // the chat would make it news.
            if (before !== undefined && found.wait.since > before.since) {
              yield* note(id, { since: found.wait.since, asks: before.asks });
            }
            return null;
          }
          const seconds = yield* idleNow;
          if (seconds === null) return found;
          const now = yield* Clock.currentTimeMillis;
          const lastInput = now - seconds * 1000;
          const { since } = found.wait;
          // Open on a screen nobody sits at is not seen.
          if (lastInput > Date.parse(since) && ownerWasIn(found.shell, since)) {
            yield* note(id, found.wait);
            return null;
          }
          const rest = Math.min(lastInput + IN_USE_MS, until) - now;
          if (rest <= 0) return found;
          yield* Effect.sleep(rest);
        }
      });

      /** Runs while a chat waits; ends once every phone has its alert or there is none to send. */
      const tell = Effect.fnUntraced(function* (id: string) {
        // Noted all the same: a phone added later must not hear of every old wait at once.
        if (!(yield* push.ready)) {
          const found = yield* waitNow(id);
          if (found !== null) yield* note(id, found.wait);
          return;
        }
        yield* Effect.sleep(DUE);
        let found = yield* unheard(id, told.get(id), HOLD_MS);
        let to: ReadonlyArray<string> | undefined;
        for (let tries = 0; found !== null; tries++) {
          const { wait, shell } = found;
          const code = ticketCodeOf(shell);
          const liveCode = isLiveStepChat(shell) ? sessionCodeOf(shell) : null;
          const { again, reached } = yield* push.send(
            {
              // A chat's title can hold a client's words, that of a live step's fork too.
              title: code ?? (liveCode === null ? "Resolver" : `Live step of ${liveCode}`),
              body: wait.body,
              threadId: id,
              ...(wait.test && code !== null ? { test: code } : {}),
            },
            to,
          );
          const all = again?.length === 0;
          if (reached || all) yield* note(id, wait);
          if (all) return;
          yield* Effect.sleep(
            `${RETRY_MINUTES[Math.min(tries, RETRY_MINUTES.length - 1)]!} minutes`,
          );
          found = yield* unheard(id, undefined, 0);
          // Something new since then is for every phone, not only for the one that missed it.
          const news = found !== null && isNews(found.wait, wait, found.shell);
          to = news ? undefined : (again ?? undefined);
        }
      });

      const fibers = yield* FiberMap.make<string>();
      const look = Effect.fnUntraced(function* (id: string) {
        const chat = steps.get(id);
        if (chat === undefined || chat.asideUntil !== null) {
          // Its fiber first: it could note an alert that is just going out.
          yield* FiberMap.remove(fibers, id);
          if (told.delete(id)) yield* save;
          return;
        }
        const waits = yield* waitNow(id).pipe(
          Effect.map((found) => found !== null),
          // It may wait: its fiber reads it again.
          Effect.orElseSucceed(() => true),
        );
        if (!waits) return yield* FiberMap.remove(fibers, id);
        yield* FiberMap.run(
          fibers,
          id,
          tell(id).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Resolver push: a waiting chat is unreadable", { error }),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 minute"), times: 60 }),
            Effect.catchCause((cause) => Effect.logError("Resolver push: an alert failed", cause)),
          ),
          { onlyIfMissing: true },
        );
      });

      const learn = Effect.fnUntraced(function* (change: HarnessNextSteps | "notices") {
        const touched = new Set<string>();
        if (change === "notices" || change.reset) {
          const before = asking;
          asking = (yield* notices.list()).filter(noticeAsks);
          for (const { threadId } of [...before, ...asking]) {
            if (threadId !== null) touched.add(threadId).add(chatOf(threadId));
          }
        }
        if (change !== "notices") {
          if (change.reset) {
            started = true;
            for (const id of [...steps.keys(), ...told.keys()]) touched.add(id);
            steps.clear();
          }
          for (const chat of change.steps) {
            steps.set(chat.threadId, chat);
            const noticed = asking.some(({ threadId }) => threadId === chat.threadId);
            if (noticed && chat.asksIn !== undefined) touched.add(chat.asksIn);
          }
          for (const id of change.gone) steps.delete(id);
          for (const id of [...change.steps.map((chat) => chat.threadId), ...change.gone]) {
            touched.add(id);
          }
        }
        if (started) yield* Effect.forEach(touched, look, { discard: true });
      });

      yield* forkParked(
        Stream.merge(
          Stream.map(notices.topics, () => "notices" as const),
          nextSteps.changes,
          { haltStrategy: "either" },
        ).pipe(
          Stream.runForEach(learn),
          Effect.andThen(Effect.logWarning("Resolver push: the watch ended, starting it again")),
          Effect.catchCause((cause) => Effect.logError("Resolver push: watch stopped", cause)),
          Effect.andThen(Effect.sleep(WATCH_AGAIN)),
          Effect.forever,
        ),
      );
    }),
  );
