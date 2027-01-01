import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  HarnessChatStep,
  HarnessNextStep,
  HarnessNextSteps,
} from "@t3tools/contracts/harnessSessions";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { PARKED_TOPIC } from "../units/UnitBoard.ts";
import { liveThreadId } from "../tests/liveThread.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { type OwnerNotice, OwnerNotices } from "../waiting/OwnerNotices.ts";
import { layer } from "./events.ts";
import { type Delivery, HarnessPush } from "./HarnessPush.ts";
import { macIdleSeconds } from "./macIdle.ts";
import { memoryState } from "./memoryState.testkit.ts";
import type { PushAlert } from "./senders.ts";

const START = Date.UTC(2026, 11, 29, 9, 0);
const TOLD = "/state/harness-push-told.json";
const QUESTION = { kind: "request", request: "questions", questions: 1, signoff: null } as const;
const COMMAND = { ...QUESTION, request: "command" } as const;
const STOPPED = {
  kind: "stage",
  stage: 8,
  stageLabel: null,
  failed: false,
  note: null,
} as const;
const ASK = { kind: "ask", ask: "Go on?", recap: "", actions: [], canMerge: false } as const;
const WORKING = { kind: "working", plan: null } as const;

interface Sent extends PushAlert {
  readonly to: ReadonlyArray<string> | undefined;
  /** Minutes since the test began. */
  readonly at: number;
}

/** The watcher, with the chats, the phone, the owner's Mac and the notices in the test's hands. */
const start = Effect.fn("startAlerts")(function* () {
  yield* TestClock.setTime(START);
  const files = new Map<string, string>();
  const shells = new Map<string, OrchestrationV2ThreadShell>();
  const chats = new Map<string, HarnessChatStep>();
  const notices: Array<OwnerNotice> = [];
  const sent: Array<Sent> = [];
  const phone = {
    ready: true,
    /** What each send answers, one after the other; then every device has it. */
    answers: [] as Array<Delivery>,
  };
  /** Seconds since the last input on the Mac; `null` when it can't be read. */
  const mac: { idle: number | null } = { idle: 100_000 };
  const broken = { shells: false, steps: false };
  let steps = yield* Queue.unbounded<HarnessNextSteps>();
  let topics = yield* Queue.unbounded<string>();
  const now = Effect.map(Clock.currentTimeMillis, (at) =>
    DateTime.formatIso(DateTime.makeUnsafe(at)),
  );

  const watcher = layer(Effect.sync(() => mac.idle)).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Orchestrator.OrchestratorV2, {
          getThreadShell: (id: string) =>
            Effect.suspend(() =>
              broken.shells
                ? Effect.fail({ message: "unreadable" })
                : Effect.succeed(shells.get(id) ?? null),
            ),
        } as never),
        Layer.succeed(NextSteps, {
          refresh: Effect.void,
          asksIn: Effect.succeed,
          questionOf: () => Effect.succeed(null),
          ticketChat: () => Effect.succeed(null),
          goesOn: () => Effect.succeed(true),
          changes: Stream.suspend(() =>
            broken.steps ? Stream.die("the steps broke") : Stream.fromQueue(steps),
          ),
        }),
        Layer.succeed(OwnerNotices, {
          topics: Stream.suspend(() => Stream.fromQueue(topics)),
          list: () => Effect.sync(() => [...notices]),
        } as never),
        Layer.succeed(HarnessPush, {
          register: () => Effect.succeed(true),
          unregister: () => Effect.void,
          leave: () => Effect.void,
          ready: Effect.sync(() => phone.ready),
          send: (alert, to) =>
            Effect.map(Clock.currentTimeMillis, (at) => {
              sent.push({ ...alert, to, at: (at - START) / 60_000 });
              return phone.answers.shift() ?? { again: [], reached: true };
            }),
        }),
        memoryState(files),
      ),
    ),
  );
  const settle = TestClock.adjust(0);

  return {
    files,
    shells,
    chats,
    sent,
    phone,
    mac,
    broken,
    /**
     * Runs the server until the scope ends; a second call is the next start. `meanwhile` is what
     * happens before the chats are read.
     */
    serve: Effect.fnUntraced(function* (meanwhile: Effect.Effect<unknown> = Effect.void) {
      steps = yield* Queue.unbounded<HarnessNextSteps>();
      topics = yield* Queue.unbounded<string>();
      yield* Layer.build(watcher);
      yield* settle;
      yield* meanwhile;
      yield* Queue.offer(steps, { reset: true, steps: [...chats.values()], gone: [] });
      yield* settle;
    }),
    /** The chat stands at `step` from now on. */
    step: Effect.fnUntraced(function* (
      id: string,
      step: HarnessNextStep,
      asideUntil: string | null = null,
    ) {
      const chat = { threadId: id, since: yield* now, asideUntil, step };
      chats.set(id, chat);
      if (!shells.has(id)) shells.set(id, shell(id));
      yield* Queue.offer(steps, { reset: false, steps: [chat], gone: [] });
      yield* settle;
    }),
    /** What NextSteps says again about a chat, for example that it is no longer put aside. */
    again: Effect.fnUntraced(function* (id: string, change: Partial<HarnessChatStep>) {
      const chat = { ...chats.get(id)!, ...change };
      chats.set(id, chat);
      yield* Queue.offer(steps, { reset: false, steps: [chat], gone: [] });
      yield* settle;
    }),
    gone: Effect.fnUntraced(function* (id: string) {
      chats.delete(id);
      yield* Queue.offer(steps, { reset: false, steps: [], gone: [id] });
      yield* settle;
    }),
    notice: Effect.fnUntraced(function* (topic: string, threadId: string | null) {
      const since = yield* now;
      notices.push({ id: topic, title: "Client words", body: "More of them", threadId, since });
      yield* Queue.offer(topics, topic);
      yield* settle;
    }),
    withdraw: Effect.fnUntraced(function* (topic: string) {
      notices.splice(
        notices.findIndex(({ id }) => id === topic),
        1,
      );
      yield* Queue.offer(topics, topic);
      yield* settle;
    }),
    /** The owner opens the chat on some device. */
    opens: Effect.fnUntraced(function* (id: string) {
      const at = yield* Clock.currentTimeMillis;
      shells.set(id, { ...shells.get(id)!, lastVisitedAt: DateTime.makeUnsafe(at) });
    }),
  };
});

const shell = (id: string, code: string | null = "JKLM-595") =>
  ({
    id: ThreadId.make(id),
    title: "The client's secret project",
    issues:
      code === null
        ? []
        : [invoyerIssueLink({ code, projectId: "p" as never, createdBy: "user", linkedAt: "" })],
    lineage: { relationshipToParent: null, parentThreadId: null, rootThreadId: id },
    creationSource: "mcp",
    archivedAt: null,
    deletedAt: null,
    lastVisitedAt: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestUserAuthoredMessageAt: null,
  }) as unknown as OrchestrationV2ThreadShell;

const bodies = (sent: ReadonlyArray<Sent>) => sent.map(({ body }) => body);
const minutes = (sent: ReadonlyArray<Sent>) => sent.map(({ at }) => at);

describe("phone alerts", () => {
  it.effect(
    "a chat that still waits after a minute alerts once, one answered before does not",
    () =>
      Effect.gen(function* () {
        const live = yield* start();
        yield* live.serve();
        yield* live.step("quick", QUESTION);
        yield* live.step("slow", QUESTION);
        yield* TestClock.adjust("59 seconds");
        yield* live.step("quick", WORKING);
        assert.deepStrictEqual(live.sent, []);
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(live.sent, [
          {
            title: "JKLM-595",
            body: "Has a question for you",
            threadId: "slow",
            to: undefined,
            at: 1,
          },
        ]);
        // It goes on waiting, and NextSteps says so again.
        yield* live.again("slow", { step: { ...QUESTION, questions: 2 } });
        yield* TestClock.adjust("1 day");
        assert.lengthOf(live.sent, 1);
      }).pipe(Effect.scoped),
  );

  it.effect("an alert about a test says which ticket's test to open, and no other alert does", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      const about = (signoff: "test-ok" | "go-live" | "smoke-pass") => ({ ...QUESTION, signoff });
      live.shells.set("free", shell("free", null));
      yield* live.step("checked", about("test-ok"));
      yield* live.step("live", about("go-live"));
      yield* live.step("free", about("test-ok"));
      yield* live.step("old", about("smoke-pass"));
      yield* live.step("merge", {
        kind: "merge",
        pullRequest: 12,
        stage: 9,
        files: 1,
        lines: 2,
      });
      yield* live.step("parked", WORKING);
      yield* live.notice(`${PARKED_TOPIC}JKLM-595`, "parked");
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(
        Object.fromEntries(live.sent.map(({ threadId, test }) => [threadId, test ?? null])),
        {
          checked: "JKLM-595",
          live: "JKLM-595",
          free: null,
          old: null,
          merge: null,
          parked: null,
        },
      );
      assert.notInclude(JSON.stringify(live.sent), "secret project");
      assert.isFalse(live.sent.some((alert) => alert.test === undefined && "test" in alert));
    }).pipe(Effect.scoped),
  );

  it.effect("a chat without a ticket alerts in Resolver's name", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      live.shells.set("free", shell("free", null));
      yield* live.step("free", ASK);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(
        live.sent.map(({ title, body }) => [title, body]),
        [["Resolver", "Waits for your answer"]],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("what a live step's chat asks is said in its own name, not as the ticket's", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      const id = liveThreadId("1", false);
      live.shells.set(id, { ...shell(id), title: "Live step of JKLM-595" });
      yield* live.step(id, COMMAND);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(
        live.sent.map(({ title, threadId }) => [title, threadId]),
        [["Live step of JKLM-595", id]],
      );
      // A fork of it, or one that was renamed, can be called anything.
      const fork = liveThreadId("2", false);
      live.shells.set(fork, { ...shell(fork), title: "The client's secret project" });
      yield* live.step(fork, COMMAND);
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(live.sent.at(-1)?.threadId, fork);
      assert.strictEqual(live.sent.at(-1)?.title, "Live step of JKLM-595");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a live step that stops alerts once although its chat works, and not for each word",
    () =>
      Effect.gen(function* () {
        const live = yield* start();
        yield* live.serve();
        yield* live.step("coord", WORKING);
        yield* TestClock.adjust("5 minutes");
        const at = DateTime.formatIso(DateTime.makeUnsafe(START + 5 * 60_000));
        const liveStopped = { computer: "Mac B", command: "php artisan migrate", at };
        yield* live.again("coord", { step: { ...WORKING, liveStopped } });
        yield* TestClock.adjust("3 minutes");
        assert.deepStrictEqual(bodies(live.sent), ["Stopped on the way live"]);
        assert.deepStrictEqual(minutes(live.sent), [6]);
        // That alert stands for the question its chat asks about it, until the owner was there.
        yield* live.step("coord", { ...QUESTION, signoff: "go-live", liveStopped });
        yield* TestClock.adjust("1 hour");
        assert.lengthOf(live.sent, 1);
        yield* live.opens("coord");
        yield* live.step("coord", { ...WORKING, liveStopped });
        yield* TestClock.adjust("1 hour");
        assert.lengthOf(live.sent, 1, "it works on it, as the owner knows");
        yield* live.step("coord", { ...QUESTION, signoff: "go-live", liveStopped });
        yield* TestClock.adjust("1 hour");
        assert.lengthOf(live.sent, 2);
      }).pipe(Effect.scoped),
  );

  it.effect("a wait answered within the minute starts the minute anew when it comes back", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      yield* live.step("coord", QUESTION);
      yield* TestClock.adjust("40 seconds");
      yield* live.step("coord", WORKING);
      yield* TestClock.adjust("5 seconds");
      yield* live.step("coord", COMMAND);
      yield* TestClock.adjust("59 seconds");
      assert.deepStrictEqual(live.sent, []);
      yield* TestClock.adjust("1 second");
      assert.deepStrictEqual(bodies(live.sent), ["Asks to run a command"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a wait that changes within the minute alerts once, with its last text", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("30 seconds");
      yield* live.step("coord", ASK);
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(bodies(live.sent), ["Waits for your answer"]);
      // The change does not put it off.
      assert.deepStrictEqual(minutes(live.sent), [1]);
    }).pipe(Effect.scoped),
  );

  it.effect("an agent's notice and its wrap-up question after it are one alert", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      yield* live.step("coord", WORKING);
      yield* live.notice("push:coord", "coord");
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(bodies(live.sent), ["Needs you"]);
      yield* live.step("coord", ASK);
      yield* TestClock.adjust("1 hour");
      assert.lengthOf(live.sent, 1);
      // A question that holds its turn up is another matter.
      yield* live.step("coord", QUESTION);
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(bodies(live.sent), ["Needs you", "Has a question for you"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a notice taken back or answered, and one that asks for nobody, alert no one", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      for (const id of ["taken", "answered", "dry"]) yield* live.step(id, WORKING);
      yield* live.notice("push:taken", "taken");
      yield* live.notice("push:answered", "answered");
      yield* live.notice("accounts_dry:dry", "dry");
      yield* TestClock.adjust("30 seconds");
      yield* live.withdraw("push:taken");
      const wrote = DateTime.makeUnsafe(yield* Clock.currentTimeMillis);
      live.shells.set("answered", {
        ...live.shells.get("answered")!,
        latestUserAuthoredMessageAt: wrote,
      });
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(live.sent, []);
    }).pipe(Effect.scoped),
  );

  it.effect("what concerns a sub-session alerts for its ticket's chat, once", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      // The notice can be there before the chats are read.
      yield* live.notice("push:unit", "unit");
      // Another sub-session's report started the ticket's chat meanwhile: this one still waits.
      const later = DateTime.add(yield* DateTime.now, { seconds: 1 });
      live.shells.set("unit", shell("unit"));
      live.shells.set("coord", { ...shell("coord"), latestRunRequestedAt: later });
      yield* live.step("coord", WORKING);
      yield* live.step("unit", WORKING);
      yield* live.again("unit", { asksIn: "coord" });
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(
        live.sent.map(({ threadId, title, body }) => [threadId, title, body]),
        [["coord", "JKLM-595", "Needs you"]],
      );
      yield* live.opens("coord");
      yield* TestClock.adjust("1 minute");
      const from = { threadId: "unit", title: "The client's secret project" };
      yield* live.step("coord", { ...COMMAND, from });
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(
        live.sent.slice(1).map(({ threadId, body }) => [threadId, body]),
        [["coord", "Asks to run a command"]],
      );
      assert.notInclude(JSON.stringify(live.sent), "secret project");
    }).pipe(Effect.scoped),
  );

  it.effect("a restart alerts nobody twice, also when the question became the ticket's step", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* Effect.gen(function* () {
        yield* live.serve();
        yield* live.step("asked", QUESTION);
        yield* live.step("stopped", STOPPED);
        yield* TestClock.adjust("1 minute");
        assert.lengthOf(live.sent, 2);
        yield* TestClock.adjust("1 minute");
      }).pipe(Effect.scoped);

      // Told before it is known which chats are open.
      yield* live.serve(live.notice("push:stopped", "stopped"));
      yield* live.step("asked", STOPPED);
      yield* TestClock.adjust("1 day");
      assert.lengthOf(live.sent, 2);
      // Nothing about the chat itself is kept.
      assert.deepStrictEqual(Object.keys(JSON.parse(live.files.get(TOLD)!)), ["asked", "stopped"]);
      assert.notInclude(live.files.get(TOLD)!, "JKLM-595");
    }).pipe(Effect.scoped),
  );

  it.effect("a silent wait the owner looked at later stays silent after a restart", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* Effect.gen(function* () {
        yield* live.serve();
        yield* live.step("coord", QUESTION);
        yield* TestClock.adjust("1 minute");
        // It went on by itself and stopped: the first alert still stands for it.
        yield* live.step("coord", WORKING);
        yield* TestClock.adjust("1 minute");
        yield* live.step("coord", STOPPED);
        yield* TestClock.adjust("5 minutes");
        yield* live.opens("coord");
        yield* TestClock.adjust("1 minute");
      }).pipe(Effect.scoped);
      yield* live.serve();
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(bodies(live.sent), ["Has a question for you"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a chat the owner opened and that works and waits again alerts again", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 minute");
      yield* live.step("coord", WORKING);
      yield* TestClock.adjust("1 minute");
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 hour");
      // It went on by itself: the owner still has the first alert.
      assert.lengthOf(live.sent, 1);

      yield* live.opens("coord");
      yield* TestClock.adjust("1 minute");
      yield* live.step("coord", WORKING);
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 minute");
      assert.lengthOf(live.sent, 2);
    }).pipe(Effect.scoped),
  );

  it.effect("a chat put aside is silent, and alerts once when it comes back", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 minute");
      assert.lengthOf(live.sent, 1);
      yield* live.again("coord", { asideUntil: "2026-12-30T08:00:00.000Z" });
      yield* live.notice("push:coord", "coord");
      yield* TestClock.adjust("23 hours");
      assert.lengthOf(live.sent, 1);
      yield* live.withdraw("push:coord");
      yield* live.again("coord", { asideUntil: null });
      yield* TestClock.adjust("1 day");
      assert.lengthOf(live.sent, 2);
    }).pipe(Effect.scoped),
  );

  it.effect("a chat that is archived before its minute is over alerts nobody", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      yield* live.step("gone", STOPPED);
      yield* live.step("archived", STOPPED);
      yield* TestClock.adjust("30 seconds");
      yield* live.gone("gone");
      // NextSteps has not heard of it yet.
      const archivedAt = DateTime.makeUnsafe(yield* Clock.currentTimeMillis);
      live.shells.set("archived", { ...live.shells.get("archived")!, archivedAt });
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(live.sent, []);
    }).pipe(Effect.scoped),
  );

  it.effect("while the Mac is in use an alert is held until two minutes without input", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      live.mac.idle = 10;
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(live.sent, []);
      live.mac.idle = 119;
      yield* TestClock.adjust("110 seconds");
      assert.deepStrictEqual(live.sent, []);
      live.mac.idle = 120;
      yield* TestClock.adjust("1 second");
      assert.lengthOf(live.sent, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("fifteen minutes is the longest an alert is held", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      live.mac.idle = 0;
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(minutes(live.sent), [16]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a chat the owner opened at the Mac meanwhile alerts nobody, now or after a restart",
    () =>
      Effect.gen(function* () {
        const live = yield* start();
        yield* Effect.gen(function* () {
          yield* live.serve();
          live.mac.idle = 5;
          yield* live.step("coord", STOPPED);
          yield* TestClock.adjust("90 seconds");
          yield* live.opens("coord");
          yield* TestClock.adjust("1 hour");
          assert.deepStrictEqual(live.sent, []);
        }).pipe(Effect.scoped);
        live.mac.idle = 10_000;
        yield* live.serve();
        yield* TestClock.adjust("1 hour");
        assert.deepStrictEqual(live.sent, []);
      }).pipe(Effect.scoped),
  );

  it.effect("a chat that only stands open on a Mac nobody touches does alert", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      live.mac.idle = 300;
      yield* live.step("coord", STOPPED);
      yield* live.opens("coord");
      yield* TestClock.adjust("1 minute");
      assert.lengthOf(live.sent, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("a Mac that does not say counts as one nobody uses", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      live.mac.idle = null;
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 minute");
      assert.lengthOf(live.sent, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("a phone out of reach is tried again after 1, 2, 5 and 10 minutes, alone", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      const out = { again: ["token-b"], reached: true };
      live.phone.answers.push(out, out, out, out, out, out);
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("30 minutes");
      assert.deepStrictEqual(minutes(live.sent), [1, 2, 4, 9, 19, 29]);
      assert.deepStrictEqual(
        live.sent.map(({ to }) => to),
        [undefined, ...Array.from({ length: 5 }, () => ["token-b"])],
      );
      // The other phone has it, so a restart starts nothing over.
      assert.property(JSON.parse(live.files.get(TOLD)!), "coord");
      yield* live.step("coord", WORKING);
      yield* TestClock.adjust("1 day");
      assert.lengthOf(live.sent, 6);
    }).pipe(Effect.scoped),
  );

  it.effect("an alert that failed as a whole is tried again for every phone", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      live.phone.answers.push({ again: null, reached: false });
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("1 minute");
      assert.isFalse(live.files.has(TOLD));
      yield* TestClock.adjust("1 day");
      assert.deepStrictEqual(
        live.sent.map(({ to, at }) => [to, at]),
        [
          [undefined, 1],
          [undefined, 2],
        ],
      );
      assert.property(JSON.parse(live.files.get(TOLD)!), "coord");
    }).pipe(Effect.scoped),
  );

  it.effect("after a night offline every waiting chat alerts once, also across a restart", () =>
    Effect.gen(function* () {
      const live = yield* start();
      const offline = { again: ["token-a"], reached: false };
      yield* Effect.gen(function* () {
        yield* live.serve();
        live.phone.answers.push(...Array.from({ length: 200 }, () => offline));
        yield* live.step("one", STOPPED);
        yield* live.step("two", QUESTION);
        yield* TestClock.adjust("8 hours");
        assert.isAbove(live.sent.length, 10);
        assert.isFalse(live.files.has(TOLD));
      }).pipe(Effect.scoped);

      live.phone.answers.length = 0;
      live.sent.length = 0;
      yield* live.serve();
      yield* TestClock.adjust("1 day");
      assert.deepStrictEqual(live.sent.map(({ threadId }) => threadId).toSorted(), ["one", "two"]);
    }).pipe(Effect.scoped),
  );

  it.effect("without a phone waits are noted, so adding one brings no burst", () =>
    Effect.gen(function* () {
      const live = yield* start();
      yield* live.serve();
      live.phone.ready = false;
      yield* live.step("old", STOPPED);
      assert.property(JSON.parse(live.files.get(TOLD)!), "old");
      live.phone.ready = true;
      yield* live.again("old", { step: { ...STOPPED, stageLabel: "In testing" } });
      yield* TestClock.adjust("1 hour");
      assert.deepStrictEqual(live.sent, []);
      yield* live.step("new", STOPPED);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(
        live.sent.map(({ threadId }) => threadId),
        ["new"],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("a chat that can't be read, or steps that break off, only delay the alert", () =>
    Effect.gen(function* () {
      const live = yield* start();
      live.broken.steps = true;
      yield* live.serve();
      live.broken.steps = false;
      live.broken.shells = true;
      yield* TestClock.adjust("10 seconds");
      yield* live.step("coord", STOPPED);
      yield* TestClock.adjust("90 seconds");
      assert.deepStrictEqual(live.sent, []);
      live.broken.shells = false;
      yield* TestClock.adjust("1 hour");
      assert.lengthOf(live.sent, 1);
    }).pipe(Effect.scoped),
  );
});

describe("macIdleSeconds", () => {
  const idleFrom = (run: ProcessRunner.ProcessRunner["Service"]["run"]) =>
    macIdleSeconds.pipe(Effect.provideService(ProcessRunner.ProcessRunner, { run }));
  const printed = (stdout: string) =>
    idleFrom(() =>
      Effect.succeed({
        stdout,
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
    );

  it.effect("reads the seconds since the last input, and says when it can't", () =>
    Effect.gen(function* () {
      const output = `+-o IOHIDSystem  <class IOHIDSystem, id 0x1000004d5, registered, matched>
    {
      "HIDIdleTime" = 52482375125
      "HIDParameters" = {"HIDClickTime"=500000000}
    }
`;
      assert.strictEqual(yield* printed(output), 52);
      assert.isNull(yield* printed("no such class"));
      const failed = new ProcessRunner.ProcessTimeoutError({
        command: "ioreg",
        argumentCount: 0,
        timeoutMs: 5000,
      });
      assert.isNull(yield* idleFrom(() => Effect.fail(failed)));
    }),
  );
});
