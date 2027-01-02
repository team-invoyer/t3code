import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  HarnessChatStep,
  HarnessNextStep,
  HarnessNextSteps,
} from "@t3tools/contracts/harnessSessions";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { LiveSteps } from "../tests/LiveSteps.ts";
import { TestStore } from "../tests/TestStore.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { layer } from "./InvoyerStatus.ts";
import { plainLine } from "./ticketStatus.ts";

const START = Date.UTC(2027, 0, 1, 9, 0);
const at = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(START + minutes * 60_000));
const ROUTE = "https://invoyer.cloud/api/v1/resolver/status";
const WORKING = {
  kind: "working",
  plan: { step: 1, of: 3, name: "Write the rules", next: "Test them" },
} as const;

const STAGE = { kind: "stage", stage: 6, stageLabel: null, failed: false, note: null } as const;

interface Sent {
  /** Seconds since the start. */
  readonly after: number;
  readonly method: string;
  readonly url: string;
  readonly token: string | undefined;
  readonly body: {
    readonly computer: object;
    readonly sent_at: string;
    readonly tickets: ReadonlyArray<Record<string, unknown>>;
  };
}

/** The reporter over a stand-in Invoyer, with the chats, the sign-in and the answers in the test's hands. */
const setup = Effect.fn("setupStatus")(function* () {
  yield* TestClock.setTime(START);
  const world = {
    token: "one" as string | null,
    /** What Invoyer answers; null never does. */
    answer: (): Response | null => Response.json({ data: {} }),
    tests: [] as ReadonlyArray<object>,
    question: null as string | null,
  };
  const sent: Array<Sent> = [];
  const warned: Array<string> = [];
  const chats = new Map<string, { readonly code: string; readonly chat: HarnessChatStep }>();
  let steps = yield* Queue.unbounded<HarnessNextSteps>();
  const services = Layer.mergeAll(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.gen(function* () {
          const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
          sent.push({
            after: (now - START) / 1_000,
            method: request.method,
            url: request.url,
            token: request.headers.authorization?.replace("Bearer ", ""),
            body:
              request.body._tag === "Uint8Array"
                ? JSON.parse(new TextDecoder().decode(request.body.body))
                : undefined,
          });
          const answer = world.answer();
          return answer === null
            ? yield* Effect.never
            : HttpClientResponse.fromWeb(request, answer);
        }),
      ),
    ),
    Layer.succeed(IssueTrackerHost.IssueTrackerHost, {
      credentials: {
        get: () =>
          Effect.sync(() =>
            world.token === null ? Option.none() : Option.some({ token: world.token, fields: {} }),
          ),
      },
    }),
    Layer.succeed(ServerEnvironment, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("mac-a")),
      getDescriptor: Effect.succeed({ label: "Mac A" } as never),
    }),
    Layer.succeed(Orchestrator.OrchestratorV2, {
      getShellSnapshot: ({ threadIds }: { readonly threadIds: ReadonlyArray<string> }) =>
        Effect.sync(() => ({
          threads: threadIds.flatMap((id) => {
            const chat = chats.get(id);
            if (chat === undefined) return [];
            const link = { projectId: "p", createdBy: "user", linkedAt: at(0) } as const;
            return [
              {
                id,
                issues: [invoyerIssueLink({ ...link, code: chat.code } as never)],
                lineage: {
                  rootThreadId: id,
                  parentThreadId: null,
                  relationshipToParent: null,
                },
              },
            ];
          }),
        })),
    } as never),
    Layer.succeed(NextSteps, {
      changes: Stream.suspend(() => Stream.fromQueue(steps)),
      questionOf: () => Effect.sync(() => world.question),
    } as never),
    Layer.succeed(TestStore, { newest: Effect.sync(() => world.tests) } as never),
    Layer.succeed(LiveSteps, { all: Effect.succeed([]) } as never),
    Logger.layer([
      Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") warned.push(JSON.stringify(message));
      }),
    ]),
  );
  const seconds = (count: number) => TestClock.adjust(`${count} seconds`);
  const told = Effect.fnUntraced(function* (ids: ReadonlyArray<string>, gone: Array<string> = []) {
    yield* Queue.offer(steps, { reset: false, steps: ids.map((id) => chats.get(id)!.chat), gone });
    yield* TestClock.adjust(0);
  });
  return {
    world,
    sent,
    warned,
    seconds,
    /** A start of the server, with every chat as it stands. */
    serve: Effect.fnUntraced(function* () {
      steps = yield* Queue.unbounded<HarnessNextSteps>();
      yield* Layer.build(layer.pipe(Layer.provide(services)));
      yield* Queue.offer(steps, {
        reset: true,
        steps: [...chats.values()].map(({ chat }) => chat),
        gone: [],
      });
      yield* TestClock.adjust(0);
    }),
    chat: Effect.fnUntraced(function* (
      id: string,
      code: string,
      step: HarnessNextStep,
      rest: Partial<HarnessChatStep> = {},
    ) {
      const chat = { threadId: ThreadId.make(id), since: at(-5), asideUntil: null, stage: 6, step };
      chats.set(id, { code, chat: { ...chat, ...rest } });
      yield* told([id]);
    }),
    gone: Effect.fnUntraced(function* (id: string) {
      chats.delete(id);
      yield* told([], [id]);
    }),
    last: () => sent.at(-1)!.body.tickets,
  };
});

describe("InvoyerStatus", () => {
  it.effect("sends how the chats stand after a burst, then again every minute", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.serve();
      yield* live.seconds(2);
      assert.deepStrictEqual(live.sent, [
        {
          after: 2,
          method: "PUT",
          url: ROUTE,
          token: "one",
          body: {
            computer: { id: "mac-a", name: "Mac A" },
            sent_at: "2027-01-01T09:00:02.000Z",
            tickets: [
              {
                code: "ABC-1",
                state: "working",
                now: "Write the rules",
                next: "Test them",
                since: at(-5),
              },
            ],
          },
        },
      ]);

      yield* live.chat("a", "ABC-1", {
        kind: "ask",
        ask: "Merge it?",
        recap: "",
        actions: [],
        canMerge: false,
      });
      yield* live.seconds(1);
      yield* live.chat("b", "ABC-2", { kind: "units", titles: ["Cart", "Mails"] });
      yield* live.chat("rests", "ABC-3", { kind: "none", recap: "Said all.", reportsTo: null });
      yield* live.seconds(1);
      assert.lengthOf(live.sent, 2, "one list for all of them");
      assert.deepStrictEqual(
        live.last().map(({ code, state, now, next }) => [code, state, now, next]),
        [
          ["ABC-1", "needs_owner", "Merge it?", null],
          ["ABC-2", "waiting", "Cart · Mails", null],
        ],
      );
      // Said again, it is no change.
      yield* live.chat("b", "ABC-2", { kind: "units", titles: ["Cart", "Mails"] });
      yield* live.seconds(50);
      assert.lengthOf(live.sent, 2);
      yield* live.seconds(70);
      assert.deepStrictEqual(
        live.sent.map(({ after }) => after),
        [2, 4, 64, 124],
      );

      for (const id of ["a", "b"]) yield* live.gone(id);
      yield* live.seconds(2);
      assert.deepStrictEqual(live.last(), [], "it runs, and does nothing");
    }).pipe(Effect.scoped),
  );

  it.effect("names each ticket once, by the chat that carries it, and since when it is live", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      const good = { state: "good", at: at(-90), from: null, note: null, owed: [] };
      live.world.tests = [{ ticket: "ABC-1", run: "r", record: { live: good } }];
      yield* live.chat("new", "ABC-1", { kind: "done" }, { stage: 12 });
      // Another chat of the ticket has no stage.
      yield* live.chat("old", "ABC-1", WORKING, { stage: undefined as never });
      yield* live.chat("broken", "ABC-2", { kind: "done", liveBroken: { why: "An error." } });
      yield* live.chat("aside", "ABC-3", STAGE, { asideUntil: at(600) });
      yield* live.chat("blocked", "ABC-4", { kind: "unblock", reason: null });
      const liveStopped = { computer: "Mac B", command: "deploy now", at: at(-3) };
      yield* live.chat("halfway", "ABC-5", { ...WORKING, liveStopped });
      yield* live.serve();
      yield* live.seconds(2);
      assert.sameDeepMembers(
        live.last().map(({ code, state, now, since }) => [code, state, now, since]),
        [
          ["ABC-1", "done", null, at(-90)],
          ["ABC-2", "failed", "An error.", at(-5)],
          ["ABC-3", "parked", "Continue coding", at(-5)],
          ["ABC-4", "blocked", null, at(-5)],
          ["ABC-5", "blocked", "Its live step stopped at a command", at(-3)],
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("waits for tickets that are still being read after a start, but not for ever", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.chat("b", "ABC-2", { kind: "unread", ticket: "ABC-2", failed: false });
      yield* live.serve();
      yield* live.seconds(20);
      assert.lengthOf(live.sent, 0);
      yield* live.seconds(12);
      assert.lengthOf(live.sent, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("rests where Invoyer does not know the route, and asks again after a start", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      live.world.answer = () => new Response("", { status: 404 });
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live
        .serve()
        .pipe(
          Effect.andThen(live.seconds(2)),
          Effect.andThen(live.chat("a", "ABC-1", STAGE)),
          Effect.andThen(live.seconds(14 * 60)),
          Effect.scoped,
        );
      assert.lengthOf(live.sent, 1, "a change does not wake it");
      yield* live.serve();
      yield* live.seconds(2);
      assert.lengthOf(live.sent, 2);
      yield* live.seconds(16 * 60);
      assert.lengthOf(live.sent, 3);
      assert.deepStrictEqual(live.warned, []);
    }).pipe(Effect.scoped),
  );

  it.effect("stops with a refused sign-in until it is another one", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      live.world.answer = () => new Response("", { status: 401 });
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.serve();
      yield* live.seconds(60 * 60);
      assert.lengthOf(live.sent, 1);
      live.world.answer = () => Response.json({ data: {} });
      live.world.token = "two";
      yield* live.seconds(60);
      assert.deepStrictEqual(
        live.sent.slice(1).map(({ method, token }) => [method, token]),
        [
          ["DELETE", "one"],
          ["PUT", "two"],
        ],
      );
      assert.deepStrictEqual(live.warned, []);
    }).pipe(Effect.scoped),
  );

  it.effect("takes its list back once the owner signed out, and sends nothing without them", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.serve();
      yield* live.seconds(2);
      live.world.token = null;
      yield* live.seconds(10 * 60);
      assert.deepStrictEqual(
        live.sent.slice(1).map(({ method, url, token }) => [method, url, token]),
        [["DELETE", `${ROUTE}/mac-a`, "one"]],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("says once what was wrong with a list, and tries a changed one", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      live.world.answer = () =>
        Response.json(
          { message: "Invalid.", errors: { "tickets.0.since": ["Not a date: my secret"] } },
          { status: 422 },
        );
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.serve();
      yield* live.seconds(5 * 60);
      assert.lengthOf(live.sent, 1);
      yield* live.chat("a", "ABC-1", STAGE);
      yield* live.seconds(2);
      assert.lengthOf(live.sent, 2);
      assert.lengthOf(live.warned, 1);
      assert.include(live.warned[0], "422: Invalid. · tickets.0.since");
      assert.notInclude(live.warned[0], "secret");
    }).pipe(Effect.scoped),
  );

  it.effect("waits longer after each error, and never for one that hangs", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      live.world.answer = () => new Response("", { status: 503 });
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.serve();
      yield* live.seconds(60 * 60);
      const gaps = live.sent.slice(1).map(({ after }, index) => after - live.sent[index]!.after);
      assert.deepStrictEqual(gaps.slice(0, 6), [60, 120, 240, 480, 900, 900]);

      live.world.answer = () => Response.json({ data: {} });
      yield* live.seconds(15 * 60);
      live.world.answer = () => null;
      const before = live.sent.length;
      yield* live.chat("a", "ABC-1", STAGE);
      yield* live.seconds(2);
      live.world.answer = () => Response.json({ data: {} });
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.seconds(2);
      assert.strictEqual(live.sent.length, before + 2, "the next list went while the first hung");
      // The one that hung gives up later, and the newer answer stands.
      yield* live.seconds(60);
      assert.strictEqual(live.sent.length, before + 3);
      assert.deepStrictEqual(live.warned, []);
    }).pipe(Effect.scoped),
  );

  it.effect("asks every minute while Invoyer can't be reached, as after a night asleep", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      live.world.answer = () => null;
      yield* live.chat("a", "ABC-1", WORKING);
      yield* live.serve();
      yield* live.seconds(10 * 60);
      assert.isAtLeast(live.sent.length, 7);
      assert.deepStrictEqual(live.warned, []);
    }).pipe(Effect.scoped),
  );

  it.effect("shows a question, but never the command, path or secret in it", () =>
    Effect.gen(function* () {
      const live = yield* setup();
      live.world.question = "Delete ~/Code/shop/old.sql with `rm -rf old`?";
      const asks = { kind: "request", questions: 1, signoff: null } as const;
      yield* live.chat("a", "ABC-1", { ...asks, request: "questions" });
      yield* live.serve();
      yield* live.seconds(2);
      assert.strictEqual(live.last()[0]!.now, "Delete … with …?");
      live.world.question = null;
      yield* live.chat("a", "ABC-1", { ...asks, request: "command" });
      yield* live.seconds(2);
      assert.strictEqual(live.last()[0]!.now, "Allow a command");
      yield* live.chat("a", "ABC-1", { kind: "working", plan: null, background: "rm -rf /srv" });
      yield* live.seconds(2);
      assert.deepInclude(live.last()[0]!, { state: "waiting", now: null });
    }).pipe(Effect.scoped),
  );
});

it("makes one plain line of at most 200 characters", () => {
  const cut = plainLine(`${"🙂".repeat(300)} end`)!;
  assert.lengthOf(Array.from(cut), 200);
  assert.isTrue(cut.endsWith("…"));
  assert.strictEqual(
    plainLine("**Test**\n the  `cart` and/or 12/24/2026"),
    "Test the cart and/or 12/24/2026",
  );
  assert.strictEqual(plainLine("A 👨‍👩‍👧 \u202Eand 🏳️‍🌈\u200B!"), "A 👨‍👩‍👧 and 🏳️‍🌈 !");
  assert.strictEqual(plainLine("See https://a.test/x?t=1 and apps/web/src/a.ts"), "See … and …");
  assert.notInclude(plainLine("Use the token=abcdef123456 now"), "abcdef");
  assert.isTrue(plainLine(`a${"👨\u200D".repeat(200)}`)!.endsWith("👨…"));
  assert.isNull(plainLine(" \n "));
});
