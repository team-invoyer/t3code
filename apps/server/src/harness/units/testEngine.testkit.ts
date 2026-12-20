import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../../config.ts";
import {
  HarnessEngine,
  HarnessEngineError,
  type InjectedKind,
  type QueuedUnit,
  type WaitingItem,
} from "./HarnessEngine.ts";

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
    engine,
  };
};

export const baseLayer = (prefix: string) =>
  ServerConfig.layerTest(process.cwd(), { prefix }).pipe(Layer.provideMerge(NodeServices.layer));
