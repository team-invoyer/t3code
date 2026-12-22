import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../../config.ts";
import type { CutRun } from "./CutRuns.ts";
import {
  type CutStanding,
  HarnessEngine,
  HarnessEngineError,
  type InjectedKind,
  type QueuedUnit,
  type WaitingItem,
} from "./HarnessEngine.ts";

/** The cut-run half of the engine: where each run stands is the test's to say. */
const recordingCuts = () => {
  const standing = new Map<string, CutStanding>();
  const asked: Array<string> = [];
  const continued: Array<string> = [];
  const continuedAt: Array<number> = [];
  const released: Array<string> = [];
  let changed = Deferred.makeUnsafe<void>();
  const touch = () => {
    Deferred.doneUnsafe(changed, Exit.void);
    changed = Deferred.makeUnsafe<void>();
  };
  const record = (into: Array<string>, run: CutRun) =>
    Effect.sync(() => {
      into.push(run.runId);
      touch();
    });
  return {
    standing,
    asked,
    continued,
    continuedAt,
    released,
    touch,
    /** Waits until what was recorded, an owner notice included, satisfies `done`. */
    until: Effect.fn("recordingCuts.until")(function* (done: () => boolean) {
      while (!done()) yield* Deferred.await(changed);
    }),
    engine: {
      cutStanding: (run: CutRun) =>
        record(asked, run).pipe(Effect.as(standing.get(run.runId) ?? ("ready" as const))),
      continueCut: (run: CutRun) =>
        Clock.currentTimeMillis.pipe(
          Effect.tap((now) => Effect.sync(() => continuedAt.push(now))),
          Effect.andThen(record(continued, run)),
        ),
      releaseCut: (run: CutRun) => record(released, run),
    },
  };
};

/** A HarnessEngine that records what the supervisor asked of it. Test-only. */
export const recordingEngine = (
  options: { readonly failLaunchOf?: string; readonly failNotifies?: number } = {},
) => {
  let notifyFailures = options.failNotifies ?? 0;
  const sent: Array<{ threadId: string; text: string; kind: InjectedKind }> = [];
  const launched: Array<QueuedUnit> = [];
  const notified: Array<WaitingItem> = [];
  const withdrawn: Array<string> = [];
  /** Every send and withdrawal, in order. */
  const log: Array<string> = [];
  let notifiedOnce = () => {};
  /** Resolves at the first owner notice. */
  const firstNotice = new Promise<void>((resolve) => (notifiedOnce = resolve));
  const rolled: Array<{ fromThreadId: string; prompt: string }> = [];
  const stopped: Array<string> = [];
  const reopened: Array<string> = [];
  const sessions: Array<{ code: string; title: string; folder: string; unattended: boolean }> = [];
  const cuts = recordingCuts();
  const engine = HarnessEngine.of({
    sendMessage: (input) =>
      Effect.sync(() => {
        sent.push({ ...input });
        log.push(`send ${input.kind}`);
      }),
    reopenSession: (threadId) =>
      Effect.sync(() => {
        reopened.push(threadId);
      }),
    startRolledThread: (input) =>
      Effect.sync(() => {
        rolled.push(input);
        return `${input.fromThreadId}-next`;
      }),
    stopThread: (threadId) =>
      Effect.sync(() => {
        stopped.push(threadId);
      }),
    launchUnit: Effect.fn("HarnessEngine.launchUnit")(function* (unit) {
      if (unit.id === options.failLaunchOf) {
        return yield* new HarnessEngineError({ operation: "launchUnit", detail: "no" });
      }
      launched.push(unit);
    }),
    startTicketSession: (input) =>
      Effect.sync(() => {
        sessions.push(input);
        return `session-${input.code}`;
      }),
    ticketCoordinators: () => Effect.succeed([]),
    continueTicketSession: (input) =>
      Effect.sync(() => {
        sessions.push({ ...input, unattended: false });
        return { threadId: `session-${input.code}`, reopened: false };
      }),
    notifyOwner: Effect.fn("HarnessEngine.notifyOwner")(function* (item) {
      if (notifyFailures > 0) {
        notifyFailures--;
        return yield* new HarnessEngineError({ operation: "notifyOwner", detail: "offline" });
      }
      notified.push(item);
      notifiedOnce();
      cuts.touch();
    }),
    withdrawOwnerNotice: (topic) =>
      Effect.sync(() => {
        withdrawn.push(topic);
        log.push(`withdraw ${topic}`);
      }),
    projectFolder: (id) =>
      Effect.sync(() => {
        return id === 10 ? "/work/brc" : null;
      }),
    ...cuts.engine,
  });
  return {
    sent,
    launched,
    notified,
    withdrawn,
    log,
    firstNotice,
    rolled,
    stopped,
    reopened,
    sessions,
    cuts,
    engine,
  };
};

export const baseLayer = (prefix: string) =>
  ServerConfig.layerTest(process.cwd(), { prefix }).pipe(Layer.provideMerge(NodeServices.layer));
