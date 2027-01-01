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
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { SubSessions } from "../ccd/startSession.ts";
import * as ChromeMirror from "../chrome/ChromeMirror.ts";
import { ExtensionBridge, type MirrorHostEvent } from "../credentials/extensionBridge.ts";
import { HarnessGate, makeGate, memoryLedgerLayer } from "../gate/HarnessGate.ts";
import * as HarnessCards from "../mcp/HarnessCards.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import * as TicketService from "../tickets/TicketService.ts";
import * as OwnerNotices from "./OwnerNotices.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import { UnitMerges } from "../units/UnitMerges.ts";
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
  /** Branches of ended sub-sessions, all of them merged, and whether each may go. */
  readonly merged?: Readonly<Record<string, boolean>>;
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
  let hostEvent: (event: MirrorHostEvent) => void = () => undefined;
  const bridge = Layer.succeed(
    ExtensionBridge,
    ExtensionBridge.of({
      send: () => Effect.succeed({ status: "extension_unavailable" }),
      mirror: () => Effect.succeed(false),
      onMirror: (listener) => Effect.sync(() => void (hostEvent = listener)),
    }),
  );
  const context = yield* Layer.build(
    Layer.mergeAll(
      Layer.effect(TicketService.TicketService, TicketService.make).pipe(
        Layer.provide(InvoyerApi.layer.pipe(Layer.provideMerge(Layer.merge(http, host)))),
      ),
      gate,
      Layer.succeed(NextSteps, {
        changes: Stream.empty,
        refresh: Effect.void,
        asksIn: Effect.succeed,
        questionOf: () => Effect.succeed(null),
        ticketChat: () => Effect.succeed(null),
        goesOn: () => Effect.succeed(true),
      }),
      Layer.succeed(UnitBoard, {
        records: () =>
          Effect.succeed(
            Object.keys(options.merged ?? {}).map((branch) => ({
              id: branch,
              ticket: "ABC-1",
              folder: "/work/abc",
              branch,
              coordinatorThreadId: "coordinator",
              state: "ended",
              merged: true,
              parked: 0,
            })),
          ),
      } as never),
      Layer.succeed(UnitMerges, {
        merged: () => Effect.succeed(true),
        canGo: (_, branch) => Effect.succeed(options.merged?.[branch] ?? false),
      }),
      // Only a suggestion's start needs these; `startSuggestion.test.ts` covers it.
      Layer.mergeAll(
        Layer.succeed(ProjectFolders, {} as never),
        Layer.succeed(HarnessEngine, {} as never),
        Layer.succeed(SubSessions, {} as never),
        Layer.succeed(TicketCopies, {} as never),
        Layer.succeed(ProjectService, {} as never),
      ),
      Layer.succeed(ThreadManagementService, {
        getThreadShell: () => Effect.succeed(null),
      } as never),
      Layer.mergeAll(
        HarnessCards.layer,
        OwnerNotices.layer,
        ChromeMirror.layer.pipe(Layer.provide(bridge)),
      ).pipe(Layer.provideMerge(Layer.merge(baseLayer("t3-harness-waiting-"), NodeCrypto.layer))),
    ),
  );
  const cards = yield* HarnessCards.HarnessCards.pipe(Effect.provideContext(context));
  const tickets = yield* TicketService.TicketService.pipe(Effect.provideContext(context));
  const proposal: Parameters<typeof cards.propose>[0] = {
    threadId: "thread-1",
    ticketCode: "DEF-2497",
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
  /** Chrome's helper says hello, or goes away. */
  const chromeHost = (connected: boolean) =>
    Effect.sync(() => hostEvent({ type: "host", connected }));
  const items = handlers(READER).pipe(
    Effect.flatMap((all) => all[HARNESS_WAITING_WS_METHODS.items]()),
    Effect.map((list) =>
      list.map((item) => (item.kind === "mergedBranch" ? item.branch : item.kind)),
    ),
    Effect.provideContext(context),
  );
  /** Every time the client is told to read the list again; `told` runs with each. */
  const heard = Effect.fnUntraced(function* (told: Effect.Effect<void> = Effect.void) {
    const queue = yield* Queue.unbounded<number>();
    const changed = (yield* handlers(READER))[HARNESS_WAITING_WS_METHODS.itemsChanged]();
    yield* changed.pipe(
      Stream.runForEach((at) => told.pipe(Effect.andThen(Queue.offer(queue, at)))),
      Effect.forkScoped({ startImmediately: true }),
    );
    return queue;
  });
  return {
    writes,
    cards,
    tickets,
    notices,
    handlers,
    id,
    seen,
    proposeNewer,
    chromeHost,
    items,
    heard,
  };
});

describe("Waiting on you handlers", () => {
  it.effect("offers a merged branch only when it may go", () =>
    Effect.gen(function* () {
      const { items } = yield* setup({
        fail: false,
        merged: { "customer/base": false, "unit/one": true },
      });
      const offered = (yield* items).filter((item) => item.includes("/"));
      assert.deepStrictEqual(offered, ["unit/one"]);
    }),
  );

  it.effect("books a time entry once, however often the owner clicks", () =>
    Effect.gen(function* () {
      const { writes, cards, handlers, id, seen } = yield* setup({ fail: false });
      const owner = yield* handlers(OWNER);
      const listed = yield* owner[HARNESS_WAITING_WS_METHODS.cards]({});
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

  it.effect("what goes to Invoyer reads there word for word", () =>
    Effect.gen(function* () {
      const { writes, cards, tickets, handlers, id, seen } = yield* setup({ fail: false });
      const act = (yield* handlers(OWNER))[HARNESS_WAITING_WS_METHODS.actOnCard];
      yield* act({ id, action: "dismiss", seen });
      const text = "Smoked sausages & the smoke detector are in the shop, also for smokers.";
      const proposals = [
        { kind: "timeEntry", hours: 1, description: text, chain: null, runningTotal: null },
        { kind: "clientDraft", label: "Reply", text },
      ] as const;
      for (const proposal of proposals) {
        const at = { threadId: "thread-1", ticketCode: "DEF-2497", maxPending: 20 };
        const made = yield* cards.propose({ ...at, proposal });
        if (made._tag !== "proposed") return yield* Effect.die("not proposed");
        const card = { id: made.card.id, seen: HarnessCards.cardDigest(made.card) };
        yield* act({ ...card, action: "accept" });
      }
      const html = TicketService.commentHtml(text);
      yield* tickets.postComment(mintOwnerConfirmation(OWNER)!, "DEF-2497", html);
      const escaped = text.replace("&", "&amp;");
      assert.deepStrictEqual(
        writes.map(({ url, body }) => {
          const { description, body: comment } = body as Record<string, string>;
          return [url.split("/").at(-1), description ?? comment];
        }),
        [
          ["time-entries", text],
          ["comments", `<p>${escaped}</p>`],
          ["comments", `<p>${escaped}</p>`],
        ],
      );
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
      const { notices, heard } = yield* setup({ fail: false });
      const changes = yield* heard();
      const subscribed = yield* Queue.take(changes);
      yield* TestClock.adjust("1 second");
      yield* notices.put({ topic: "n1", title: "Stays", body: "Why", threadId: null });
      // A client asks again when the value differs from the one before.
      const put = yield* Queue.take(changes);
      assert.notStrictEqual(put, subscribed);
      yield* TestClock.adjust("1 second");
      yield* notices.withdraw("n1");
      assert.notStrictEqual(yield* Queue.take(changes), put);
    }),
  );

  it.effect("tells a client at once that Chrome's helper came or went", () =>
    Effect.gen(function* () {
      const { chromeHost, items, heard } = yield* setup({ fail: false });
      yield* chromeHost(true);
      const changes = yield* heard();
      const subscribed = yield* Queue.take(changes);
      yield* TestClock.adjust("1 second");
      yield* chromeHost(false);
      const went = yield* Queue.take(changes);
      assert.notStrictEqual(went, subscribed);
      assert.deepStrictEqual(yield* items, ["chromeDisconnected"]);
      yield* TestClock.adjust("1 second");
      yield* chromeHost(true);
      assert.notStrictEqual(yield* Queue.take(changes), went);
      assert.deepStrictEqual(yield* items, []);
    }),
  );

  it.effect("a client that read the list before it subscribed is told to read it once more", () =>
    Effect.gen(function* () {
      const { notices, chromeHost, items, heard } = yield* setup({ fail: false });
      yield* chromeHost(true);
      yield* chromeHost(false);
      assert.deepStrictEqual(yield* items, ["chromeDisconnected"]);
      yield* chromeHost(true);
      let first = true;
      // The helper goes in the moment the client hears that first one: that is not lost either.
      const changes = yield* heard(
        Effect.suspend(() => {
          if (!first) return Effect.void;
          first = false;
          return chromeHost(false);
        }),
      );
      yield* Queue.takeN(changes, 2);
      assert.deepStrictEqual(yield* items, ["chromeDisconnected"]);
      // Reading takes back a notice that is over, which is one more change and then no other.
      yield* notices.put({ topic: "gone", title: "Over", body: "", threadId: "deleted" });
      yield* Queue.take(changes);
      yield* items;
      yield* Queue.take(changes);
      assert.deepStrictEqual(yield* items, ["chromeDisconnected"]);
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(yield* Queue.size(changes), 0);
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
