import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as InvoyerApi from "@t3tools/issue-tracker-invoyer/server/InvoyerApi";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as HarnessCards from "../mcp/HarnessCards.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import * as TicketService from "../tickets/TicketService.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import { approveDraft, discardDraft } from "./approveDraft.ts";

const OWNER = mintOwnerConfirmation({
  sessionId: "owner",
  scopes: [AuthOrchestrationReadScope, AuthAccessWriteScope],
});

/** Real TicketService over a fake Invoyer that keeps comment 7; `fail` answers every POST 500. */
const setup = Effect.fn("setupApproveDraft")(function* (options: { readonly fail: boolean }) {
  const posts: Array<string> = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      if (request.method === "POST") posts.push(request.url);
      return Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          request.method !== "POST"
            ? Response.json({
                data: [
                  {
                    id: 7,
                    body: "<p>Hi</p>",
                    author: { id: 1, name: "Alex" },
                    created_at: "2026-12-19T10:00:00Z",
                    is_internal: false,
                    author_type: "user",
                  },
                ],
                meta: { current_page: 1, last_page: 1, per_page: 50, total: 1 },
              })
            : options.fail
              ? Response.json({ message: "down" }, { status: 500 })
              : Response.json({ success: true, data: { id: 7 } }),
        ),
      );
    }),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeedSome({ token: "inv_token", fields: {} }) },
    }),
  );
  const context = yield* Layer.build(
    Layer.mergeAll(
      Layer.effect(TicketService.TicketService, TicketService.make).pipe(
        Layer.provide(InvoyerApi.layer.pipe(Layer.provideMerge(Layer.merge(http, host)))),
      ),
      HarnessCards.layer.pipe(
        Layer.provideMerge(Layer.merge(baseLayer("t3-harness-drafts-"), NodeCrypto.layer)),
      ),
    ),
  );
  const cards = yield* HarnessCards.HarnessCards.pipe(Effect.provideContext(context));
  const tickets = yield* TicketService.TicketService.pipe(Effect.provideContext(context));
  const proposed = yield* cards.propose({
    threadId: "thread-1",
    ticketCode: "DEF-2497",
    maxPending: 20,
    proposal: { kind: "clientDraft", label: "Reply", text: "Hi" },
  });
  if (proposed._tag !== "proposed") return yield* Effect.die("the draft was not proposed");
  const approve = (seen: string) =>
    approveDraft({ cards, tickets }, OWNER, { id: proposed.card.id, text: "Hi", seen });
  return {
    posts,
    cards,
    tickets,
    approve,
    seen: HarnessCards.cardDigest(proposed.card),
    id: proposed.card.id,
  };
});

describe("approveDraft", () => {
  it.effect("posts a draft once, however often the owner clicks", () =>
    Effect.gen(function* () {
      const { posts, cards, approve, seen } = yield* setup({ fail: false });
      const exits = yield* Effect.all([Effect.exit(approve(seen)), Effect.exit(approve(seen))], {
        concurrency: 2,
      });
      assert.strictEqual(exits.filter(Exit.isSuccess).length, 1);
      assert.strictEqual(posts.length, 1);
      assert.deepStrictEqual(yield* cards.list, []);
    }),
  );

  it.effect("keeps the draft when Invoyer does not confirm the post", () =>
    Effect.gen(function* () {
      const { posts, cards, approve, seen } = yield* setup({ fail: true });
      const result = yield* approve(seen);
      assert.strictEqual(result.outcome, "not_confirmed");
      assert.strictEqual(posts.length, 1);
      const [kept] = yield* cards.list;
      // Marked, so its digest changes: the screen must read it again and say "check Invoyer".
      assert.isString(kept?.unconfirmedAt);
      assert.notStrictEqual(HarnessCards.cardDigest(kept!), seen);
      const again = yield* Effect.flip(approve(seen));
      assert.strictEqual(again.reason, "stale");
      assert.strictEqual(posts.length, 1);
    }),
  );

  it.effect("an interrupt during the post never puts a posted draft back", () =>
    Effect.gen(function* () {
      const { cards, seen, id } = yield* setup({ fail: false });
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const posted: Array<string> = [];
      const tickets = {
        postComment: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(Effect.sync(() => posted.push("posted"))),
            Effect.as({ outcome: "confirmed" as const, code: "DEF-2497", message: "ok" }),
          ),
      } as never;
      const fiber = yield* Effect.forkChild(
        approveDraft({ cards, tickets }, OWNER, { id, text: "Hi", seen }),
      );
      yield* Deferred.await(started);
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(fiber));
      // The interrupt reaches the fiber while the write is still in flight.
      for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(interrupting);
      assert.deepStrictEqual(posted, ["posted"]);
      assert.deepStrictEqual(yield* cards.list, []);
    }),
  );

  it.effect("discard needs the draft the owner saw, and only a draft", () =>
    Effect.gen(function* () {
      const { cards, seen, id } = yield* setup({ fail: false });
      const stale = yield* Effect.flip(discardDraft(cards, { id, seen: "old" }));
      assert.strictEqual(stale.reason, "stale");
      assert.strictEqual((yield* cards.list).length, 1);
      const proposed = yield* cards.propose({
        threadId: "thread-1",
        ticketCode: "DEF-2497",
        maxPending: 20,
        proposal: {
          kind: "timeEntry",
          hours: 1,
          description: "x",
          chain: null,
          runningTotal: null,
        },
      });
      if (proposed._tag !== "proposed") return yield* Effect.die("not proposed");
      const notDraft = yield* Effect.flip(
        discardDraft(cards, {
          id: proposed.card.id,
          seen: HarnessCards.cardDigest(proposed.card),
        }),
      );
      assert.strictEqual(notDraft.reason, "invalid");
      assert.strictEqual((yield* cards.list).length, 2);
      yield* discardDraft(cards, { id, seen });
      assert.deepStrictEqual(
        (yield* cards.list).map((card) => card.id),
        [proposed.card.id],
      );
    }),
  );

  it.effect("refuses a draft that changed since the owner saw it", () =>
    Effect.gen(function* () {
      const { posts, cards, approve, seen, id } = yield* setup({ fail: false });
      const taken = yield* cards.take(id);
      if (taken === null || taken === "stale") return yield* Effect.die("the draft is missing");
      yield* cards.restore({ ...taken, ticketCode: "OTHER-001" });
      const refused = yield* Effect.flip(approve(seen));
      assert.strictEqual(refused.reason, "stale");
      assert.deepStrictEqual(posts, []);
      assert.strictEqual((yield* cards.list)[0]?.ticketCode, "OTHER-001");
    }),
  );
});
