// oxlint-disable effecttsgo/node-builtin-import -- the gate needs a real scratch folder for its log.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { HARNESS_WAITING_WS_METHODS } from "@t3tools/contracts/harnessWaiting";
import * as InvoyerApi from "@t3tools/issue-tracker-invoyer/server/InvoyerApi";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import { HarnessGate, makeGate, memoryLedgerLayer } from "../gate/HarnessGate.ts";
import * as HarnessCards from "../mcp/HarnessCards.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import * as TicketService from "../tickets/TicketService.ts";
import * as OwnerNotices from "./OwnerNotices.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import { makeHarnessWaitingHandlers } from "./rpcHandlers.ts";

const OWNER = { sessionId: "owner", scopes: [AuthOrchestrationReadScope, AuthAccessWriteScope] };
const READER = { sessionId: "reader", scopes: [AuthOrchestrationReadScope] };

/** Real TicketService over a fake Invoyer; `fail` answers every write with a 500 (not confirmed). */
const setup = Effect.fn("setupWaitingHandlers")(function* (options: {
  readonly fail: boolean;
  /** What `fail` answers instead of a 500; a 4xx means Invoyer refused the write. */
  readonly status?: number;
  /** Holds every write until `release`, after telling `started`. */
  readonly hold?: {
    readonly started: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  };
}) {
  const writes: Array<{ url: string; body: unknown }> = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      if (request.method !== "GET" && request.body._tag === "Uint8Array") {
        writes.push({
          url: request.url,
          body: JSON.parse(new TextDecoder().decode(request.body.body)),
        });
      }
      const respond = Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          options.fail
            ? Response.json({ message: "down" }, { status: options.status ?? 500 })
            : Response.json({ success: true, data: {} }),
        ),
      );
      const hold = options.hold;
      return hold === undefined || request.method === "GET"
        ? respond
        : Deferred.succeed(hold.started, undefined).pipe(
            Effect.andThen(Deferred.await(hold.release)),
            Effect.andThen(respond),
          );
    }),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeedSome({ token: "inv_token", fields: {} }) },
    }),
  );
  const root = NodeFS.mkdtempSync(
    NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "harness-waiting-"),
  );
  const gate = Layer.effect(
    HarnessGate,
    makeGate({
      sshUser: NodePath.join(root, "ssh"),
      sshSystem: NodePath.join(root, "etc-ssh"),
      home: root,
      worktreesDir: "/nowhere/worktrees",
      tempDir: "/tmp",
      logFile: NodePath.join(root, "gate-log.jsonl"),
    }),
  ).pipe(Layer.provide(Layer.mergeAll(memoryLedgerLayer, NodeServices.layer)));
  const context = yield* Layer.build(
    Layer.mergeAll(
      Layer.effect(TicketService.TicketService, TicketService.make).pipe(
        Layer.provide(InvoyerApi.layer.pipe(Layer.provideMerge(Layer.merge(http, host)))),
      ),
      gate,
      Layer.succeed(NextSteps, { changes: Stream.empty, refresh: Effect.void }),
      Layer.merge(HarnessCards.layer, OwnerNotices.layer).pipe(
        Layer.provideMerge(Layer.merge(baseLayer("t3-harness-waiting-"), NodeCrypto.layer)),
      ),
    ),
  );
  const cards = yield* HarnessCards.HarnessCards.pipe(Effect.provideContext(context));
  const proposal: Parameters<typeof cards.propose>[0] = {
    threadId: "thread-1",
    ticketCode: "BRC-2497",
    maxPending: 20,
    proposal: {
      kind: "timeEntry",
      hours: 1.5,
      description: "Checked the widget.",
      chain: null,
      runningTotal: null,
    },
  };
  const proposed = yield* cards.propose(proposal);
  assert.strictEqual(proposed._tag, "proposed");
  /** Another chat of the same ticket proposes a second later; answers the new card's id. */
  const proposeNewer = TestClock.adjust("1 second").pipe(
    Effect.andThen(cards.propose({ ...proposal, threadId: "thread-2" })),
    Effect.map((newer) => (newer._tag === "proposed" ? newer.card.id : "")),
  );
  const handlers = (session: typeof OWNER | typeof READER) =>
    makeHarnessWaitingHandlers(session).pipe(Effect.provideContext(context));
  const id = proposed._tag === "proposed" ? proposed.card.id : "";
  const seen = proposed._tag === "proposed" ? HarnessCards.cardDigest(proposed.card) : "";
  const notices = yield* OwnerNotices.OwnerNotices.pipe(Effect.provideContext(context));
  return { writes, cards, notices, handlers, id, seen, proposeNewer };
});

describe("Waiting on you handlers", () => {
  it.effect("books a time entry once, however often the owner clicks", () =>
    Effect.gen(function* () {
      const { writes, cards, handlers, id, seen } = yield* setup({ fail: false });
      const owner = yield* handlers(OWNER);
      const listed = yield* owner[HARNESS_WAITING_WS_METHODS.cards]();
      assert.strictEqual(listed[0]?.seen, seen);
      const act = owner[HARNESS_WAITING_WS_METHODS.actOnCard];
      const [first, second] = yield* Effect.all(
        [
          Effect.exit(act({ id, action: "accept", seen })),
          Effect.exit(act({ id, action: "accept", seen })),
        ],
        { concurrency: 2 },
      );
      assert.strictEqual([first, second].filter(Exit.isSuccess).length, 1);
      assert.strictEqual(writes.length, 1);
      assert.isTrue(writes[0]?.url.endsWith("/api/time-entries"));
      assert.deepStrictEqual(yield* cards.list, []);
    }),
  );

  it.effect(
    "keeps the card when Invoyer does not confirm the write, and dismiss writes nothing",
    () =>
      Effect.gen(function* () {
        const failing = yield* setup({ fail: true });
        const act = (yield* failing.handlers(OWNER))[HARNESS_WAITING_WS_METHODS.actOnCard];
        const unconfirmed = yield* act({ id: failing.id, action: "accept", seen: failing.seen });
        assert.strictEqual(unconfirmed?.outcome, "not_confirmed");
        const [kept] = yield* failing.cards.list;
        assert.isString(kept?.unconfirmedAt, "marked, so the screen reads it again");
        const attempted = failing.writes.length;
        // The old view is stale now: the owner must see "check Invoyer first" before acting.
        const stale = yield* Effect.flip(
          act({ id: failing.id, action: "accept", seen: failing.seen }),
        );
        assert.strictEqual(stale.reason, "stale");
        assert.strictEqual(failing.writes.length, attempted);

        const dismissed = yield* act({
          id: failing.id,
          action: "dismiss",
          seen: HarnessCards.cardDigest(kept!),
        });
        assert.isNull(dismissed);
        assert.strictEqual(failing.writes.length, attempted);
        assert.deepStrictEqual(yield* failing.cards.list, []);
      }),
  );

  it.effect("an interrupt during the booking never puts a booked card back", () =>
    Effect.gen(function* () {
      const hold = { started: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
      const { writes, cards, handlers, id, seen } = yield* setup({ fail: false, hold });
      const act = (yield* handlers(OWNER))[HARNESS_WAITING_WS_METHODS.actOnCard];
      const fiber = yield* Effect.forkChild(act({ id, action: "accept", seen }));
      yield* Deferred.await(hold.started);
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(fiber));
      // The interrupt reaches the fiber while the write is still in flight.
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      yield* Deferred.succeed(hold.release, undefined);
      yield* Fiber.join(interrupting);
      assert.strictEqual(writes.length, 1);
      assert.deepStrictEqual(yield* cards.list, []);
    }),
  );

  it.effect("a click on a replaced card books nothing and says why", () =>
    Effect.gen(function* () {
      const { writes, cards, handlers, id, seen, proposeNewer } = yield* setup({ fail: false });
      const newer = yield* proposeNewer;
      const act = (yield* handlers(OWNER))[HARNESS_WAITING_WS_METHODS.actOnCard];
      const refused = yield* Effect.flip(act({ id, action: "accept", seen }));
      assert.strictEqual(refused.reason, "not-found");
      assert.strictEqual(
        refused.detail,
        "The card is gone: it was decided already, or a newer one took its place.",
      );
      assert.deepStrictEqual(writes, []);
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => card.id),
        [newer],
      );
    }),
  );

  /** The owner books the first card, and a newer one comes before Invoyer answers `status`. */
  const newerDuringBooking = Effect.fn("newerDuringBooking")(function* (status: number) {
    const hold = { started: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };
    const { cards, handlers, id, seen, proposeNewer } = yield* setup({ fail: true, status, hold });
    const act = (yield* handlers(OWNER))[HARNESS_WAITING_WS_METHODS.actOnCard];
    const booking = yield* Effect.forkChild(Effect.exit(act({ id, action: "accept", seen })));
    yield* Deferred.await(hold.started);
    const newer = yield* proposeNewer;
    yield* Deferred.succeed(hold.release, undefined);
    const booked = yield* Fiber.join(booking);
    const open = (yield* cards.list).map((card) => [card.id, card.unconfirmedAt !== undefined]);
    return { booked, id, newer, open };
  });

  it.effect("a refused booking does not bring its card back beside a newer one", () =>
    Effect.gen(function* () {
      const { booked, newer, open } = yield* newerDuringBooking(422);
      assert.isTrue(Exit.isFailure(booked));
      assert.deepStrictEqual(open, [[newer, false]]);
    }),
  );

  it.effect("a booking Invoyer did not confirm comes back marked, beside a newer card", () =>
    Effect.gen(function* () {
      const { booked, id, newer, open } = yield* newerDuringBooking(500);
      assert.isTrue(Exit.isSuccess(booked));
      assert.deepStrictEqual(open, [
        [newer, false],
        [id, true],
      ]);
    }),
  );

  it.effect("a refused booking stays gone when the newer card is unconfirmed by then", () =>
    Effect.gen(function* () {
      const { cards, id, proposeNewer } = yield* setup({ fail: false });
      const older = yield* cards.take(id);
      const newer = yield* cards.take(yield* proposeNewer);
      assert.isTrue(older !== null && older !== "stale" && newer !== null && newer !== "stale");
      if (older === null || older === "stale" || newer === null || newer === "stale") return;
      yield* cards.restore({ ...newer, unconfirmedAt: newer.createdAt });
      yield* cards.restore(older);
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => card.id),
        [newer.id],
      );
    }),
  );

  it.effect("a refused booking comes back beside an older unconfirmed card", () =>
    Effect.gen(function* () {
      const { cards, handlers, id, proposeNewer } = yield* setup({ fail: true, status: 422 });
      const older = yield* cards.take(id);
      assert.isTrue(older !== null && older !== "stale");
      if (older === null || older === "stale") return;
      yield* cards.restore({ ...older, unconfirmedAt: older.createdAt });
      const newer = yield* proposeNewer;
      const act = (yield* handlers(OWNER))[HARNESS_WAITING_WS_METHODS.actOnCard];
      const clicked = (yield* cards.list).find((card) => card.id === newer);
      const refused = yield* Effect.flip(
        act({ id: newer, action: "accept", seen: HarnessCards.cardDigest(clicked!) }),
      );
      assert.strictEqual(refused.reason, "write-failed");
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => card.id),
        [id, newer],
      );
    }),
  );

  it.effect("a newer card of another ticket or kind keeps no card from coming back", () =>
    Effect.gen(function* () {
      const { cards } = yield* setup({ fail: false });
      const propose = (ticketCode: string, kind: "timeEntry" | "clientDraft") =>
        TestClock.adjust("1 second").pipe(
          Effect.andThen(
            cards.propose({
              threadId: "thread-1",
              ticketCode,
              maxPending: 20,
              proposal:
                kind === "timeEntry"
                  ? { kind, hours: 1, description: "Work.", chain: null, runningTotal: null }
                  : { kind, label: "client comment", text: "Hello." },
            }),
          ),
          Effect.map((made) => (made._tag === "proposed" ? made.card.id : "")),
        );
      const entry = yield* propose("ACME-1", "timeEntry");
      const draft = yield* propose("ACME-2", "clientDraft");
      const taken = [yield* cards.take(entry), yield* cards.take(draft)];
      yield* propose("ACME-1", "clientDraft");
      yield* propose("ACME-2", "timeEntry");
      for (const card of taken) if (card !== null && card !== "stale") yield* cards.restore(card);
      const open = (yield* cards.list).map((card) => card.id);
      assert.includeMembers(open, [entry, draft]);
    }),
  );

  it.effect("only the owner dismisses a notice", () =>
    Effect.gen(function* () {
      const { notices, handlers } = yield* setup({ fail: false });
      yield* notices.put({ topic: "n1", title: "Blocked", body: "Needs you", threadId: "t1" });
      const asReader = (yield* handlers(READER))[HARNESS_WAITING_WS_METHODS.dismissNotice];
      assert.isTrue(Exit.isFailure(yield* Effect.exit(asReader({ id: "n1" }))));
      assert.strictEqual((yield* notices.list()).length, 1);
      yield* (yield* handlers(OWNER))[HARNESS_WAITING_WS_METHODS.dismissNotice]({ id: "n1" });
      assert.deepStrictEqual(yield* notices.list(), []);
    }),
  );

  it.effect("tells a client at once that a notice was put or taken back", () =>
    Effect.gen(function* () {
      const { notices, handlers } = yield* setup({ fail: false });
      const changed = (yield* handlers(READER))[HARNESS_WAITING_WS_METHODS.itemsChanged]();
      const heard = yield* Queue.unbounded<number>();
      yield* changed.pipe(
        Stream.runForEach((at) => Queue.offer(heard, at)),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* notices.put({ topic: "n1", title: "Stays", body: "Why", threadId: null });
      const put = yield* Queue.take(heard);
      yield* TestClock.adjust("1 second");
      yield* notices.withdraw("n1");
      // A client asks again when the value differs from the one before.
      assert.notStrictEqual(yield* Queue.take(heard), put);
    }),
  );

  it.effect("refuses card actions from a session without access:write", () =>
    Effect.gen(function* () {
      const { writes, cards, handlers, id, seen } = yield* setup({ fail: false });
      const act = (yield* handlers(READER))[HARNESS_WAITING_WS_METHODS.actOnCard];
      const refused = yield* Effect.exit(act({ id, action: "accept", seen }));
      assert.isTrue(Exit.isFailure(refused));
      assert.deepStrictEqual(writes, []);
      assert.strictEqual((yield* cards.list).length, 1);
    }),
  );

  it.effect("refuses an act on a card that changed since the owner saw it", () =>
    Effect.gen(function* () {
      const { writes, cards, handlers, id, seen } = yield* setup({ fail: false });
      const taken = yield* cards.take(id);
      assert.isTrue(taken !== null && taken !== "stale");
      if (taken === null || taken === "stale") return;
      yield* cards.restore({ ...taken, ticketCode: "OTHER-001" });
      const act = (yield* handlers(OWNER))[HARNESS_WAITING_WS_METHODS.actOnCard];
      for (const action of ["accept", "dismiss"] as const) {
        const refused = yield* Effect.flip(act({ id, action, seen }));
        assert.strictEqual(refused.reason, "stale");
      }
      assert.deepStrictEqual(writes, []);
      assert.strictEqual((yield* cards.list)[0]?.ticketCode, "OTHER-001");
    }),
  );
});
