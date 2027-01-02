import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ServerConfig } from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import {
  AccountRouter,
  AccountStoreError,
  layer as accountRouterLayer,
} from "../accounts/AccountRouter.ts";
import type { Choice } from "../accounts/router.ts";
import { temporaryHome } from "../accounts/testHome.testkit.ts";
import { ClaudeReach } from "./ClaudeReach.ts";
import type { CutReason, CutRun } from "./CutRuns.ts";
import {
  type CutStanding,
  HarnessEngine,
  HarnessEngineError,
  type InjectedKind,
  type LiveStepChat,
  type QueuedUnit,
  type WaitingItem,
} from "./HarnessEngine.ts";
import { layer as supervisorLayer } from "./Supervisor.ts";
import { layer as unitBoardLayer } from "./UnitBoard.ts";

/** The cut-run half of the engine: where each run stands is the test's to say. */
const recordingCuts = () => {
  const standing = new Map<string, CutStanding>();
  const asked: Array<string> = [];
  const continued: Array<string> = [];
  const reasons: Array<CutReason> = [];
  /** What asking for an account answered, each time. */
  const chosen: Array<Choice["_tag"]> = [];
  const lastFailed = new Map<string, string | null>();
  /** The runs whose waits are being written to disk, as each write begins. */
  const stored: Array<string> = [];
  const continuedAt: Array<number> = [];
  const released: Array<string> = [];
  /** What fails until the test mends it: reading accounts or a chat's runs, or starting a turn. */
  const broken = new Set<"accounts" | "chat" | "start">();
  /** How long starting a turn takes. */
  const start = { takes: Duration.zero };
  /** What else happens while an account is being chosen. */
  const choosing = { meanwhile: Effect.void as Effect.Effect<void> };
  /** The runs asked to go on, as each start begins. */
  const starting: Array<string> = [];
  const unless = <A>(part: "accounts" | "chat" | "start", effect: Effect.Effect<A>) =>
    Effect.suspend((): Effect.Effect<A, HarnessEngineError> =>
      broken.has(part)
        ? Effect.fail(new HarnessEngineError({ operation: part, detail: "broken" }))
        : effect,
    );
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
    reasons,
    chosen,
    stored,
    /** A thread's last run, when it failed; `<thread>-run` unless the test says. */
    lastFailed,
    continuedAt,
    released,
    broken,
    start,
    starting,
    choosing,
    touch,
    /** Waits until what was recorded, an owner notice included, satisfies `done`. */
    until: Effect.fn("recordingCuts.until")(function* (done: () => boolean) {
      while (!done()) yield* Deferred.await(changed);
    }),
    engine: {
      cutStanding: (run: CutRun) =>
        record(asked, run).pipe(
          Effect.andThen(
            unless(
              "chat",
              Effect.sync(() => standing.get(run.runId) ?? ("ready" as const)),
            ),
          ),
        ),
      lastFailedRun: (threadId: string) =>
        unless(
          "chat",
          Effect.sync(() =>
            lastFailed.has(threadId) ? lastFailed.get(threadId)! : `${threadId}-run`,
          ),
        ),
      continueCut: (run: CutRun, reason: CutReason) =>
        record(starting, run).pipe(
          Effect.andThen(
            unless(
              "start",
              Effect.suspend(() => Effect.sleep(start.takes)).pipe(
                Effect.andThen(Clock.currentTimeMillis),
                Effect.tap((now) =>
                  Effect.sync(() => {
                    continuedAt.push(now);
                    reasons.push(reason);
                  }),
                ),
                Effect.andThen(record(continued, run)),
              ),
            ),
          ),
        ),
      releaseCut: (run: CutRun) => record(released, run),
    },
  };
};

/** The owner reads the app's notes in the chat too: nothing in them is only for an agent. */
const ownerMayRead = (text: string) => {
  if (/smok|\.(?:py|sh)\b|\.claude\b/iu.test(text)) throw new Error(`Not for the owner: ${text}`);
};

/** A HarnessEngine that records what the supervisor asked of it. Test-only. */
export const recordingEngine = (
  options: { readonly failLaunchOf?: string; readonly failNotifies?: number } = {},
) => {
  let notifyFailures = options.failNotifies ?? 0;
  const sent: Array<{ threadId: string; text: string; kind: InjectedKind }> = [];
  const saidOnce = new Set<string>();
  /** Whether the chats have yet to read what was sent. */
  const unread = { notes: false };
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
  const closed: Array<{ threadId: string; force: boolean }> = [];
  /** What closing a session answers, one after the other; then it always ends. */
  const closing: Array<boolean> = [];
  const sessions: Array<{ code: string; title: string; folder: string; unattended: boolean }> = [];
  const liveSteps: Array<LiveStepChat> = [];
  const cuts = recordingCuts();
  const engine = HarnessEngine.of({
    sendMessage: (input) =>
      Effect.sync(() => {
        ownerMayRead(input.text);
        const { once, ...note } = input;
        if (once !== undefined && saidOnce.has(once)) return false;
        if (once !== undefined) saidOnce.add(once);
        sent.push(note);
        log.push(`send ${input.kind}`);
        return true;
      }),
    replaceNote: ({ threadId, begins, text }) =>
      Effect.sync(() => {
        ownerMayRead(text);
        const note = sent.findLast(
          (entry) => entry.threadId === threadId && entry.text.startsWith(begins),
        );
        if (!unread.notes || note === undefined) return false;
        note.text = text;
        return true;
      }),
    reopenSession: (threadId) =>
      Effect.sync(() => {
        reopened.push(threadId);
      }),
    closeSession: (input) =>
      Effect.sync(() => {
        closed.push(input);
        return input.force || (closing.shift() ?? true);
      }),
    startRolledThread: (input) =>
      Effect.sync(() => {
        rolled.push(input);
        return `${input.fromThreadId}-next`;
      }),
    whyNoStart: () => Effect.succeed(null),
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
    startLiveStep: (input) => Effect.sync(() => void liveSteps.push(input)),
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
        cuts.touch();
      }),
    ticketFolder: () => Effect.succeed(null),
    linkedTickets: () => Effect.succeed([]),
    mainRepositories: () => Effect.succeed([]),
    projectFolder: (id) =>
      Effect.sync(() => {
        return id === 10 ? "/work/def" : null;
      }),
    ...cuts.engine,
  });
  return {
    sent,
    unread,
    launched,
    notified,
    withdrawn,
    log,
    firstNotice,
    rolled,
    stopped,
    reopened,
    closed,
    closing,
    liveSteps,
    sessions,
    cuts,
    engine,
  };
};

/** `security` over an in-memory Keychain. */
const keychainRunner = () => {
  const items = new Map<string, string>();
  const done = (code: number, stdout = "") =>
    Effect.succeed({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });
  return ProcessRunner.ProcessRunner.of({
    run: (input) => {
      const service = input.args[input.args.indexOf("-s") + 1] ?? "";
      if (input.args[0] === "find-generic-password") {
        const token = items.get(service);
        return token === undefined ? done(44) : done(0, `${token}\n`);
      }
      const line = /-s "([^"]+)" -a "harness" -w "((?:[^"\\]|\\.)*)"/.exec(input.stdin ?? "");
      if (line === null) return done(1);
      items.set(line[1]!, line[2]!);
      return done(0);
    },
  });
};

/** Claude's side of the line, up or down as the test says; a check it breaks is a defect. */
export const line = (up: boolean | "broken" = true) => ({ up, checks: 0 });

/** The real supervisor, board and accounts over an engine and a line the test holds. */
export const supervisorLayerTest = (
  recorded: Pick<ReturnType<typeof recordingEngine>, "cuts" | "engine">,
  outage = line(),
) =>
  supervisorLayer.pipe(
    Layer.provideMerge(
      Layer.succeed(ClaudeReach, {
        answers: () =>
          Effect.suspend(() => {
            outage.checks++;
            recorded.cuts.touch();
            return outage.up === "broken"
              ? Effect.die("the check broke")
              : Effect.succeed(outage.up);
          }),
      }),
    ),
    Layer.provideMerge(unitBoardLayer),
    Layer.provideMerge(
      Layer.effect(
        AccountRouter,
        Effect.map(AccountRouter, (router) => ({
          ...router,
          setWaiting: Effect.fn("AccountRouter.setWaiting")(function* (threadId, needs, cut) {
            if (cut !== undefined) recorded.cuts.stored.push(cut.runId);
            recorded.cuts.touch();
            yield* router.setWaiting(threadId, needs, cut);
          }),
          chooseFor: Effect.fn("AccountRouter.chooseFor")(function* (input) {
            if (recorded.cuts.broken.has("accounts")) {
              return yield* new AccountStoreError({ operation: "read", detail: "broken" });
            }
            yield* recorded.cuts.choosing.meanwhile;
            const choice = yield* router.chooseFor(input);
            recorded.cuts.chosen.push(choice._tag);
            recorded.cuts.touch();
            return choice;
          }),
        })),
      ).pipe(Layer.provide(accountRouterLayer)),
    ),
    Layer.provideMerge(Layer.succeed(HarnessEngine, recorded.engine)),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(ProcessRunner.ProcessRunner, keychainRunner()),
        Layer.succeed(HostProcess.Environment, { HOME: "/home/owner" }),
        temporaryHome,
        NodeCrypto.layer,
      ),
    ),
    Layer.provideMerge(baseLayer("harness-supervisor-test-")),
  );

export const baseLayer = (prefix: string) =>
  ServerConfig.layerTest(process.cwd(), { prefix }).pipe(Layer.provideMerge(NodeServices.layer));
