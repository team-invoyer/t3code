import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { HARNESS_WAITING_WS_METHODS } from "@t3tools/contracts/harnessWaiting";
import { TicketError, type TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { SubSessions } from "../ccd/startSession.ts";
import { ChromeMirror } from "../chrome/ChromeMirror.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import * as HarnessCards from "../mcp/HarnessCards.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { HarnessEngine, HarnessEngineError } from "../units/HarnessEngine.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import { OwnerNotices } from "./OwnerNotices.ts";
import { makeHarnessWaitingHandlers } from "./rpcHandlers.ts";

const OWNER = { sessionId: "owner", scopes: [AuthOrchestrationReadScope, AuthAccessWriteScope] };
const READER = { sessionId: "reader", scopes: [AuthOrchestrationReadScope] };
const CREATED: TicketWriteResult = {
  outcome: "confirmed",
  message: "Invoyer created ABC-171.",
  code: "ABC-171",
};

type Session = Extract<HarnessCards.CardProposal, { readonly kind: "session" }>;
const NEW_TICKET: Session = {
  kind: "session",
  title: "Speed up the seller list",
  why: "It loads in 6 seconds with 400 sellers.",
  prompt: "Load the list page by page.",
  place: "newTicket",
  project: { id: 7, name: "Shop" },
  repository: null,
};
const PART: Session = { ...NEW_TICKET, place: "ticket", repository: "api" };

const setup = Effect.fn("setupSuggestions")(function* () {
  /** What the outside answers; a test changes it as it goes. */
  const world = {
    folder: "/code/shop" as string | null,
    whyNoStart: null as string | null,
    create: Effect.succeed(CREATED) as Effect.Effect<TicketWriteResult, TicketError>,
    open: Effect.succeed("thread-171") as Effect.Effect<string, HarnessEngineError>,
    /** The chat the ticket has now, and those that are archived or gone. */
    ticketChat: "thread-1" as string | null,
    archived: [] as ReadonlyArray<string>,
    gone: [] as ReadonlyArray<string>,
    /** The repositories each chat has a copy of. */
    copies: { "thread-1": ["api"] } as Readonly<Record<string, ReadonlyArray<string>>>,
  };
  const created: Array<unknown> = [];
  const opened: Array<unknown> = [];
  const delegated: Array<unknown> = [];
  const base = yield* Layer.build(
    Layer.merge(baseLayer("t3-harness-suggestions-"), NodeCrypto.layer),
  );
  const outside = Layer.mergeAll(
    Layer.succeed(TicketService, {
      createTask: (_owner: unknown, input: unknown) =>
        Effect.suspend(() => {
          created.push(input);
          return world.create;
        }),
    } as never),
    Layer.succeed(ProjectFolders, {
      folderFor: () => Effect.sync(() => world.folder),
    } as never),
    Layer.succeed(HarnessEngine, {
      whyNoStart: () => Effect.sync(() => world.whyNoStart),
      continueTicketSession: (input: unknown) =>
        Effect.suspend(() => {
          opened.push(input);
          return Effect.map(world.open, (threadId) => ({ threadId, reopened: false }));
        }),
    } as never),
    Layer.succeed(ThreadManagementService, {
      getThreadShell: (id: string) =>
        Effect.sync(() =>
          world.gone.includes(id)
            ? null
            : {
                id,
                projectId: "project-1",
                archivedAt: world.archived.includes(id) ? "2026-12-29T10:00:00.000Z" : null,
                deletedAt: null,
              },
        ),
    } as never),
    Layer.succeed(SubSessions, {
      startForOwner: (input: { readonly parent: { readonly id: string } }) =>
        Effect.sync(() => {
          delegated.push({ ...input, parent: input.parent.id });
          return "thread-child";
        }),
    } as never),
    Layer.succeed(ProjectService, {
      getById: () => Effect.succeedSome({ workspaceRoot: "/code/shop" }),
    } as never),
    Layer.succeed(TicketCopies, {
      names: (threadId: string) => Effect.sync(() => world.copies[threadId] ?? []),
    } as never),
    Path.layer,
    Layer.succeed(HarnessGate, {} as never),
    Layer.succeed(NextSteps, {
      ticketChat: () => Effect.sync(() => world.ticketChat),
    } as never),
    Layer.succeed(OwnerNotices, { topics: Stream.empty } as never),
    Layer.succeed(ChromeMirror, { hostChanges: Stream.empty } as never),
  );
  /** One run of the server: the next one reads the same folder and remembers nothing else. */
  const boot = Effect.gen(function* () {
    const context = yield* Layer.build(
      Layer.merge(Layer.fresh(HarnessCards.layer), outside).pipe(
        Layer.provide(Layer.succeedContext(base)),
      ),
    );
    const cards = yield* HarnessCards.HarnessCards.pipe(Effect.provideContext(context));
    const handlers = (session: typeof OWNER) =>
      makeHarnessWaitingHandlers(session).pipe(Effect.provideContext(context));
    const owner = yield* handlers(OWNER);
    const list = (withSuggestions = true) =>
      owner[HARNESS_WAITING_WS_METHODS.cards](withSuggestions ? { withSuggestions } : {});
    /** From the view with the whole brief, unless `seenBrief` says otherwise. */
    const act = (click: Parameters<(typeof owner)["harnessWaiting.actOnCard"]>[0]) =>
      owner[HARNESS_WAITING_WS_METHODS.actOnCard]({ seenBrief: true, ...click });
    const only = Effect.map(list(), (all) => {
      assert.lengthOf(all, 1);
      return all[0]!;
    });
    /** The owner's click on the one card as it is listed now. */
    const click = (action: "accept" | "dismiss" | "later" = "accept", until?: string) =>
      Effect.flatMap(only, ({ id, seen }) =>
        act({ id, seen, action, ...(until === undefined ? {} : { until }) }),
      );
    const suggest = (proposal: Session = NEW_TICKET, threadId = "thread-1") =>
      cards.propose({
        threadId,
        ticketCode: "ABC-160",
        proposal,
        maxPending: 3,
        runId: "run-1",
      });
    return { cards, handlers, list, act, only, click, suggest, owner };
  });
  return { world, created, opened, delegated, boot, ...(yield* boot) };
});

const refusedTicket = new TicketError({
  operation: "createTask",
  reason: "rejected",
  detail: "Invoyer said no (422): no",
});

describe("Suggested sessions", () => {
  it.effect("Start makes the ticket, opens its chat with the brainstorm and leaves one line", () =>
    Effect.gen(function* () {
      const { click, suggest, only, created, opened } = yield* setup();
      yield* suggest();
      const result = yield* click();
      assert.strictEqual(result?.code, "ABC-171");
      assert.deepStrictEqual(created, [
        {
          projectId: 7,
          title: "Speed up the seller list",
          type: 3,
          scope: "It loads in 6 seconds with 400 sellers.\n\nLoad the list page by page.",
        },
      ]);
      assert.deepStrictEqual(opened, [
        {
          code: "ABC-171",
          title: "ABC-171 Speed up the seller list",
          folder: "/code/shop",
          firstMessage:
            "ABC-171 brainstorm\n\nThis ticket comes from a suggestion in ABC-160. Begin with the brainstorm.",
        },
      ]);
      const card = yield* only;
      assert.deepStrictEqual(card.started, { code: "ABC-171", threadId: "thread-171" });
      assert.strictEqual(card.runId, "run-1");
      assert.isNull(card.unconfirmedAt);
    }),
  );

  it.effect("only the owner's device starts, puts aside or dismisses", () =>
    Effect.gen(function* () {
      const { suggest, only, handlers, created } = yield* setup();
      yield* suggest();
      const { id, seen } = yield* only;
      const act = (yield* handlers(READER))[HARNESS_WAITING_WS_METHODS.actOnCard];
      for (const action of ["accept", "dismiss", "later"] as const) {
        const refused = yield* Effect.flip(
          act({ id, action, seen, until: "2030-01-01T07:00:00Z" }),
        );
        assert.strictEqual(refused.reason, "owner-confirmation-required");
      }
      assert.deepStrictEqual(created, []);
      assert.isUndefined((yield* only).started);
    }),
  );

  it.effect("one that opens new ground starts only where its whole brief is shown", () =>
    Effect.gen(function* () {
      const { suggest, only, act, created, delegated, world } = yield* setup();
      const place = Effect.map(only, ({ startsAt, worksOn }) => ({ startsAt, worksOn }));
      const inRow = Effect.flatMap(only, ({ id, seen }) =>
        act({ id, seen, action: "accept", seenBrief: false }),
      );
      const { id } = yield* Effect.andThen(suggest(PART), only);
      assert.deepStrictEqual(yield* place, { startsAt: "row", worksOn: "api" });
      // The ticket took a second repository in, or went on in a chat that has another one.
      for (const copies of [["api", "shop"], ["shop"], []]) {
        world.copies = { "thread-1": copies };
        assert.deepStrictEqual(yield* place, { startsAt: "view", worksOn: "api" });
        const refused = yield* Effect.flip(inRow);
        assert.strictEqual(refused.reason, "stale");
        assert.include(refused.detail, "Open it first");
      }
      world.copies = { "thread-1": ["shop"], "thread-9": ["api"] };
      world.ticketChat = "thread-9";
      assert.strictEqual((yield* place).startsAt, "row");
      yield* act({ id, seen: (yield* only).seen, action: "dismiss" });

      // A new ticket sends its text to Invoyer.
      yield* suggest({ ...NEW_TICKET, title: "Another title" });
      assert.deepStrictEqual(yield* place, { startsAt: "view", worksOn: "shop" });
      assert.strictEqual((yield* Effect.flip(inRow)).reason, "stale");
      assert.deepStrictEqual([created, delegated], [[], []]);
    }),
  );

  it.effect("one in the only repository of its project starts in its row", () =>
    Effect.gen(function* () {
      const { suggest, only, act, delegated, world } = yield* setup();
      yield* suggest({ ...PART, repository: null });
      const { id, seen, startsAt, worksOn } = yield* only;
      assert.deepStrictEqual({ startsAt, worksOn }, { startsAt: "row", worksOn: "shop" });
      // Where it would work can't be said, so it is read first.
      world.gone = ["thread-1"];
      assert.strictEqual((yield* only).startsAt, "view");
      world.gone = [];
      yield* act({ id, seen, action: "accept", seenBrief: false });
      assert.lengthOf(delegated, 1);
      assert.isUndefined((yield* only).startsAt);
    }),
  );

  it.effect("two clicks at once and a third one later start it once", () =>
    Effect.gen(function* () {
      const { world, suggest, only, list, act, created, opened } = yield* setup();
      yield* suggest();
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      world.create = Deferred.succeed(asked, undefined).pipe(
        Effect.andThen(Deferred.await(answer)),
        Effect.as(CREATED),
      );
      const { id, seen } = yield* only;
      const first = yield* Effect.forkChild(act({ id, action: "accept", seen }));
      yield* Deferred.await(asked);
      // Another window reads the list meanwhile: it is the same card, and still can't start twice.
      const [meanwhile] = yield* list();
      assert.strictEqual(meanwhile?.seen, seen);
      assert.isNull(meanwhile?.unconfirmedAt ?? null);
      const second = yield* Effect.forkChild(Effect.exit(act({ id, action: "accept", seen })), {
        startImmediately: true,
      });
      const dismissed = yield* Effect.exit(act({ id, action: "dismiss", seen }));
      yield* Deferred.succeed(answer, undefined);
      yield* Fiber.join(first);
      for (const late of [yield* Fiber.join(second), dismissed]) {
        assert.include((yield* Effect.flip(late)).detail, "being started");
      }
      const after = yield* only;
      for (const old of [seen, after.seen]) {
        assert.strictEqual(
          (yield* Effect.flip(act({ id, action: "accept", seen: old }))).reason,
          "not-found",
        );
      }
      assert.lengthOf(created, 1);
      assert.lengthOf(opened, 1);
    }),
  );

  it.effect("a card that changed since the owner saw it does nothing", () =>
    Effect.gen(function* () {
      const { suggest, only, act, click, created } = yield* setup();
      yield* suggest();
      const { id, seen } = yield* only;
      yield* click("later", "2030-01-01T07:00:00.000Z");
      const stale = yield* Effect.flip(act({ id, action: "accept", seen }));
      assert.strictEqual(stale.reason, "stale");
      assert.deepStrictEqual(created, []);
    }),
  );

  it.effect("a ticket Invoyer refused changes nothing, and Start works again", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, opened } = yield* setup();
      yield* suggest();
      const before = yield* only;
      world.create = Effect.fail(refusedTicket);
      assert.strictEqual((yield* Effect.flip(click())).reason, "write-failed");
      assert.deepStrictEqual(yield* only, before);
      assert.deepStrictEqual(opened, []);
      world.create = Effect.succeed(CREATED);
      yield* click();
      assert.strictEqual((yield* only).started?.threadId, "thread-171");
    }),
  );

  it.effect("a ticket Invoyer did not confirm keeps the card, marked", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, opened } = yield* setup();
      yield* suggest();
      world.create = Effect.succeed({ outcome: "not_confirmed", message: "Look.", code: null });
      assert.strictEqual((yield* click())?.outcome, "not_confirmed");
      const card = yield* only;
      assert.isString(card.unconfirmedAt);
      assert.isUndefined(card.started);
      assert.deepStrictEqual(opened, []);
    }),
  );

  it.effect("a ticket Invoyer named but did not confirm exists: no second one is made", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, created, opened } = yield* setup();
      yield* suggest();
      world.create = Effect.succeed({
        outcome: "not_confirmed",
        message: "Look.",
        code: "ABC-171",
      });
      assert.strictEqual((yield* click())?.outcome, "not_confirmed");
      assert.deepStrictEqual((yield* only).started, { code: "ABC-171", threadId: null });
      assert.strictEqual((yield* Effect.flip(click())).reason, "not-found");
      assert.lengthOf(created, 1);
      assert.deepStrictEqual(opened, []);
    }),
  );

  it.effect("a chat that did not open leaves the ticket's code and never a second ticket", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, created } = yield* setup();
      yield* suggest();
      world.open = Effect.fail(
        new HarnessEngineError({ operation: "startTicketSession", detail: "no room" }),
      );
      const failed = yield* Effect.flip(click());
      assert.strictEqual(failed.reason, "write-failed");
      assert.include(failed.detail, "ABC-171 was created");
      const card = yield* only;
      assert.deepStrictEqual(card.started, { code: "ABC-171", threadId: null });
      assert.isNull(card.unconfirmedAt);
      world.open = Effect.succeed("thread-171");
      assert.strictEqual((yield* Effect.flip(click())).reason, "not-found");
      assert.lengthOf(created, 1);
      // It can be cleared away once the owner opened the ticket.
      yield* click("dismiss");
    }),
  );

  it.effect("a project without a folder here makes no ticket", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, created } = yield* setup();
      yield* suggest();
      const before = yield* only;
      world.folder = null;
      assert.include((yield* Effect.flip(click())).detail, "Shop has no folder");
      assert.isUndefined((yield* only).worksOn);
      assert.deepStrictEqual(created, []);
      world.folder = "/code/shop";
      assert.deepStrictEqual(yield* only, before);
    }),
  );

  it.effect("a computer that can't start a chat makes no ticket and no sub-session", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, created, opened, delegated } = yield* setup();
      world.whyNoStart = "This computer has none of your Claude rules.";
      for (const proposal of [NEW_TICKET, { ...PART, title: "Load the list by page" }]) {
        yield* suggest(proposal);
        const before = yield* only;
        assert.strictEqual((yield* Effect.flip(click())).detail, world.whyNoStart);
        assert.deepStrictEqual(yield* only, before);
        yield* click("dismiss");
      }
      assert.deepStrictEqual([created, opened, delegated], [[], [], []]);
    }),
  );

  it.effect("a server that stops before Invoyer answers leaves the card marked, not lost", () =>
    Effect.gen(function* () {
      const { world, suggest, click, boot, created } = yield* setup();
      yield* suggest();
      const asked = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      world.create = Deferred.succeed(asked, undefined).pipe(
        Effect.andThen(Deferred.await(stopped)),
        Effect.andThen(Effect.fail(refusedTicket)),
      );
      const unanswered = yield* Effect.forkChild(Effect.exit(click()));
      yield* Deferred.await(asked);
      const card = yield* Effect.ensuring(
        Effect.flatMap(boot, (next) => next.only),
        Deferred.succeed(stopped, undefined),
      );
      yield* Fiber.join(unanswered);
      assert.isString(card.unconfirmedAt);
      assert.isUndefined(card.started);
      assert.lengthOf(created, 1);
    }),
  );

  it.effect("a part of the ticket starts as a sub-session of the chat that suggested it", () =>
    Effect.gen(function* () {
      const { suggest, only, click, created, opened, delegated } = yield* setup();
      const made = yield* suggest(PART);
      const result = yield* click();
      assert.strictEqual(result?.code, "ABC-160");
      assert.deepStrictEqual(delegated, [
        {
          parent: "thread-1",
          title: "Speed up the seller list",
          prompt: "Load the list page by page.",
          repository: "api",
          key: made._tag === "proposed" ? made.card.id : "",
        },
      ]);
      assert.deepStrictEqual((yield* only).started, { code: "ABC-160", threadId: "thread-child" });
      assert.deepStrictEqual([...created, ...opened], []);
    }),
  );

  it.effect("a part starts in the chat its ticket has now, also after a move or an archive", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, delegated } = yield* setup();
      yield* suggest(PART);
      world.archived = ["thread-1"];
      world.ticketChat = "thread-new";
      yield* click();
      assert.deepInclude(delegated[0], { parent: "thread-new" });
      // Its line stays under the answer that suggested it, and leads to the sub-session.
      const card = yield* only;
      assert.strictEqual(card.threadId, "thread-1");
      assert.strictEqual(card.started?.threadId, "thread-child");
    }),
  );

  it.effect("a part of a ticket without an open chat stays; a new ticket needs none", () =>
    Effect.gen(function* () {
      const { world, suggest, only, click, delegated } = yield* setup();
      yield* suggest(PART);
      const before = yield* only;
      world.ticketChat = null;
      for (const lost of [{ archived: ["thread-1"] }, { archived: [], gone: ["thread-1"] }]) {
        Object.assign(world, lost);
        assert.include((yield* Effect.flip(click())).detail, "ABC-160 has no open chat");
      }
      assert.deepStrictEqual(delegated, []);
      assert.deepStrictEqual(yield* only, before);
      yield* click("dismiss");
      yield* suggest(NEW_TICKET, "thread-2");
      yield* click();
      assert.strictEqual((yield* only).started?.code, "ABC-171");
    }),
  );

  it.effect("before the chats are read the suggesting one is asked", () =>
    Effect.gen(function* () {
      const { world, suggest, click, delegated } = yield* setup();
      yield* suggest(PART);
      world.ticketChat = null;
      yield* click();
      assert.deepInclude(delegated[0], { parent: "thread-1" });
    }),
  );

  it.effect("Later puts it aside until the hour the owner's device names", () =>
    Effect.gen(function* () {
      const { suggest, only, click, act, cards } = yield* setup();
      yield* suggest();
      const until = "2030-01-01T07:00:00.000Z";
      // Kept as the hour it names, whatever else a client writes into it.
      assert.isNull(yield* click("later", "Tue, 01 Jan 2030 07:00:00 GMT (morning)"));
      assert.strictEqual((yield* only).asideUntil, until);
      for (const wrong of [undefined, "soon"]) {
        assert.include((yield* Effect.flip(click("later", wrong))).detail, "until");
      }
      // Bookkeeping has no Later.
      const entry = yield* cards.propose({
        threadId: "thread-1",
        ticketCode: "ABC-160",
        maxPending: 20,
        proposal: {
          kind: "timeEntry",
          hours: 1,
          description: "Work.",
          chain: null,
          runningTotal: null,
        },
      });
      const card = entry._tag === "proposed" ? entry.card : null;
      const refused = yield* Effect.flip(
        act({ id: card!.id, action: "later", seen: HarnessCards.cardDigest(card!), until }),
      );
      assert.include(refused.detail, "Only a suggestion");
      assert.lengthOf(yield* cards.list, 2);
    }),
  );

  it.effect("a client that does not know suggestions gets the rest of the list", () =>
    Effect.gen(function* () {
      const { suggest, cards, list } = yield* setup();
      yield* suggest();
      yield* cards.propose({
        threadId: "thread-1",
        ticketCode: "ABC-160",
        maxPending: 20,
        proposal: { kind: "clientDraft", label: "client comment", text: "Hello." },
      });
      const kinds = (all: ReadonlyArray<{ readonly proposal: { readonly kind: string } }>) =>
        all.map(({ proposal }) => proposal.kind);
      assert.deepStrictEqual(kinds(yield* list(false)), ["clientDraft"]);
      assert.deepStrictEqual(kinds(yield* list()), ["session", "clientDraft"]);
    }),
  );

  it.effect("every open window hears of a new, a started and a dismissed card", () =>
    Effect.gen(function* () {
      const { suggest, click, owner } = yield* setup();
      const heard = yield* Queue.unbounded<number>();
      yield* owner[HARNESS_WAITING_WS_METHODS.itemsChanged]().pipe(
        Stream.runForEach((at) => Queue.offer(heard, at)),
        Effect.forkScoped({ startImmediately: true }),
      );
      let last = yield* Queue.take(heard);
      for (const change of [suggest(), click("later", "2030-01-01T07:00:00.000Z"), click()]) {
        yield* TestClock.adjust("1 second");
        yield* change;
        const at = yield* Queue.take(heard);
        assert.notStrictEqual(at, last);
        last = at;
        yield* Queue.clear(heard);
      }
    }),
  );

  it.effect(
    "a chat keeps three open suggestions, and a dismissed title stays dismissed there",
    () =>
      Effect.gen(function* () {
        const { suggest, cards, list, act } = yield* setup();
        const titled = (title: string, threadId?: string) =>
          suggest({ ...NEW_TICKET, title }, threadId);
        yield* titled("One");
        yield* titled("Two");
        yield* titled("Three");
        assert.strictEqual((yield* titled("Four"))._tag, "tooMany");
        assert.strictEqual((yield* titled("Four", "thread-2"))._tag, "proposed");
        assert.deepStrictEqual(yield* titled(" two "), { _tag: "known", as: "open" });
        const two = (yield* list()).find(
          ({ proposal }) => "title" in proposal && proposal.title === "Two",
        )!;
        yield* act({ id: two.id, action: "dismiss", seen: two.seen });
        assert.notInclude(
          (yield* cards.list).map(({ id }) => id),
          two.id,
        );
        assert.deepStrictEqual(yield* titled("TWO"), { _tag: "known", as: "dismissed" });
        assert.strictEqual((yield* titled("Two", "thread-2"))._tag, "proposed");
        // Dismissed made room for one more, and a started one is not suggested again either.
        assert.strictEqual((yield* titled("Four"))._tag, "proposed");
        const one = (yield* list())[0]!;
        yield* act({ id: one.id, action: "accept", seen: one.seen });
        assert.deepStrictEqual(yield* titled("One"), { _tag: "known", as: "started" });
        assert.strictEqual((yield* titled("Five"))._tag, "proposed");
      }),
  );

  it.effect("what is settled is remembered up to a limit, and without its brief", () =>
    Effect.gen(function* () {
      const { cards, suggest, list, act, boot } = yield* setup();
      for (let index = 0; index < HarnessCards.MAX_SETTLED + 5; index++) {
        yield* suggest({ ...NEW_TICKET, title: `Idea ${index}` });
        const open = (yield* list())[0]!;
        yield* act({ id: open.id, action: "dismiss", seen: open.seen });
      }
      yield* suggest({ ...NEW_TICKET, title: "Stays" });
      assert.deepStrictEqual(yield* suggest({ ...NEW_TICKET, title: "Idea 5" }), {
        _tag: "known",
        as: "dismissed",
      });
      assert.strictEqual((yield* suggest({ ...NEW_TICKET, title: "Idea 1" }))._tag, "proposed");
      yield* suggest(PART, "thread-2");
      const part = (yield* list()).at(-1)!;
      yield* act({ id: part.id, action: "accept", seen: part.seen });
      const started = (yield* (yield* boot).list()).at(-1)!;
      assert.strictEqual(started.started?.threadId, "thread-child");
      assert.strictEqual(started.proposal.kind === "session" && started.proposal.prompt, "");
      assert.lengthOf(yield* cards.list, 3);
    }),
  );
});
