import { assert, describe, it } from "@effect/vitest";
import { mcpClientScopes, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as InvoyerApi from "@t3tools/issue-tracker-invoyer/server/InvoyerApi";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { mintOwnerConfirmation, type OwnerConfirmation } from "./ownerConfirmation.ts";
import * as TicketService from "./TicketService.ts";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

const TASK = {
  ticket_id: "JKLM-595",
  title: "Resolver on T3",
  internal_stage: 6,
  internal_stage_label: "In development",
  project: { id: 15, name: "invoyer admin" },
  internal_description: "<h2>CURRENT STATE</h2><p>NEXT ACTION: merge U3</p>",
};

function fakeInvoyer(answer: (seen: Seen) => Response) {
  const requests: Seen[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : undefined;
      const seen = { method: request.method, url: request.url, body };
      requests.push(seen);
      return Effect.sync(() => HttpClientResponse.fromWeb(request, answer(seen)));
    }),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeedSome({ token: "inv_secret", fields: {} }) },
    }),
  );
  const service = TicketService.make.pipe(
    Effect.provide(InvoyerApi.layer.pipe(Layer.provideMerge(Layer.merge(http, host)))),
  );
  return { service, requests };
}

const owner = mintOwnerConfirmation({ sessionId: "owner-phone", scopes: AuthStandardClientScopes });
if (owner === null) throw new Error("the owner's scopes must mint a confirmation");

const reasonOf = <A>(effect: Effect.Effect<A, { readonly reason: string }>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error.reason));

/** A PUT that Invoyer answers 200 and then reads back with `held` merged over the task. */
const putThenRead = (held: Record<string, unknown>) => (seen: Seen) =>
  seen.method === "PUT"
    ? Response.json({ success: true, data: {} })
    : Response.json({ data: { ...TASK, ...held } });

describe("TicketService", () => {
  it.effect("says where a ticket is in Invoyer, and asks for its project once", () =>
    Effect.gen(function* () {
      const uuid = (digit: string) => `${digit.repeat(8)}-1111-4111-8111-${digit.repeat(12)}`;
      let project = (): Response => new Response("down", { status: 503 });
      const { service, requests } = fakeInvoyer(({ url }) =>
        url.includes("/api/projects/")
          ? project()
          : Response.json({ data: { ...TASK, uuid: uuid("a") } }),
      );
      const tickets = yield* service;
      assert.isFalse("url" in (yield* tickets.get("JKLM-595")), "the ticket is there without it");
      project = () => Response.json({ data: { id: 15, uuid: "../login" } });
      yield* TestClock.adjust("1 minute");
      assert.isFalse("url" in (yield* tickets.get("JKLM-595")), "no address is made from that");

      project = () => Response.json({ data: { id: 15, uuid: uuid("b") } });
      const other = fakeInvoyer(({ url }) =>
        url.includes("/api/projects/")
          ? project()
          : Response.json({ data: { ...TASK, uuid: uuid("a") } }),
      );
      const fresh = yield* other.service;
      for (let read = 0; read < 2; read++) {
        assert.strictEqual(
          (yield* fresh.get("JKLM-595")).url,
          `https://invoyer.cloud/projects/${uuid("b")}?ticket=${uuid("a")}`,
        );
      }
      const asked = (seen: typeof requests) =>
        seen.filter(({ url }) => url === "https://invoyer.cloud/api/projects/15").length;
      assert.deepStrictEqual([asked(requests), asked(other.requests)], [2, 1]);
    }),
  );

  it.effect("the agent cannot set stage 12", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(putThenRead({ internal_stage: 12 }));
      const tickets = yield* service;
      assert.strictEqual(
        yield* reasonOf(tickets.updateTicket({ code: "JKLM-595", stage: 12 })),
        "invalid",
      );
      assert.strictEqual(requests.length, 0);
    }),
  );

  it.effect("the agent cannot move a Verified live task to any stage", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(putThenRead({ internal_stage: 12 }));
      const tickets = yield* service;
      for (const stage of [6, 10, 13]) {
        assert.strictEqual(
          yield* reasonOf(
            tickets.updateTicket({
              code: "JKLM-595",
              stage,
              blockedReason: "late",
              flowchart: "x",
            }),
          ),
          "invalid",
        );
      }
      assert.deepStrictEqual(
        requests.filter((seen) => seen.method === "PUT"),
        [],
      );
    }),
  );

  it.effect("stage 13 needs a blocked reason, for the agent and the owner", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(putThenRead({}));
      const tickets = yield* service;
      assert.strictEqual(
        yield* reasonOf(tickets.updateTicket({ code: "JKLM-595", stage: 13, blockedReason: " " })),
        "invalid",
      );
      assert.strictEqual(yield* reasonOf(tickets.setStage(owner, "JKLM-595", 13)), "invalid");
      assert.strictEqual(requests.length, 0);
    }),
  );

  it.effect("stage 13 with a reason is written and read back", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(
        putThenRead({ internal_stage: 13, internal_stage_blocked_reason: "2 parked questions" }),
      );
      const result = yield* (yield* service).updateTicket({
        code: "JKLM-595",
        stage: 13,
        blockedReason: "2 parked questions",
      });
      assert.strictEqual(result.outcome, "confirmed");
      assert.deepStrictEqual(requests.find((seen) => seen.method === "PUT")?.body, {
        internal_stage_blocked_reason: "2 parked questions",
        internal_stage: 13,
      });
    }),
  );

  it.effect("a write the read-back does not show is not_confirmed", () =>
    Effect.gen(function* () {
      const { service } = fakeInvoyer(putThenRead({ internal_stage: 6 }));
      const result = yield* (yield* service).setStage(owner, "JKLM-595", 7);
      assert.strictEqual(result.outcome, "not_confirmed");
      const kept = fakeInvoyer(putThenRead({ internal_stage: 7 }));
      assert.strictEqual(
        (yield* (yield* kept.service).setStage(owner, "JKLM-595", 7)).outcome,
        "confirmed",
      );
    }),
  );

  it.effect("sets a stage once from where it was, also for two clicks at the same time", () =>
    Effect.gen(function* () {
      let at = 11;
      const { service, requests } = fakeInvoyer(({ method, body }) => {
        if (method === "PUT") at = (body as { internal_stage: number }).internal_stage;
        return Response.json({ success: true, data: { ...TASK, internal_stage: at } });
      });
      const tickets = yield* service;
      const click = tickets.setStage(owner, "JKLM-595", 12, undefined, 11);
      const both = yield* Effect.all([click, click], { concurrency: "unbounded" });
      assert.deepStrictEqual(
        both.map(({ outcome }) => outcome),
        ["confirmed", "confirmed"],
      );
      assert.lengthOf(
        requests.filter(({ method }) => method === "PUT"),
        1,
      );
      at = 6;
      assert.strictEqual(yield* reasonOf(click), "rejected");
      assert.strictEqual(at, 6, "it went back meanwhile");
    }),
  );

  it.effect("does not call a ticket verified that could not be read back", () =>
    Effect.gen(function* () {
      let written = false;
      const { service } = fakeInvoyer(({ method }) => {
        if (method === "PUT") written = true;
        else if (written) return new Response("down", { status: 503 });
        return Response.json({ success: true, data: { ...TASK, internal_stage: 11 } });
      });
      const tickets = yield* service;
      const told: number[] = [];
      yield* Effect.forkScoped(
        Stream.runForEach(tickets.readings, ({ stage }) => Effect.sync(() => told.push(stage))),
      );
      yield* Effect.yieldNow;
      const { outcome } = yield* tickets.setStage(owner, "JKLM-595", 12, undefined, 11);
      yield* Effect.yieldNow;
      assert.strictEqual(outcome, "not_confirmed");
      assert.notInclude(told, 12);
    }).pipe(Effect.scoped),
  );

  it.effect("owner writes refuse anything the RPC layer did not mint", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(() =>
        Response.json({ success: true, data: { id: 1 } }),
      );
      const tickets = yield* service;
      const forged = { _tag: "OwnerConfirmation", sessionId: "agent" } as OwnerConfirmation;
      assert.strictEqual(
        yield* reasonOf(tickets.postComment(forged, "JKLM-595", "<p>hi</p>")),
        "owner-confirmation-required",
      );
      assert.strictEqual(
        yield* reasonOf(tickets.setStage(forged, "JKLM-595", 12, undefined, 11)),
        "owner-confirmation-required",
      );
      assert.strictEqual(requests.length, 0);
      assert.isNull(
        mintOwnerConfirmation({ sessionId: "agent", scopes: mcpClientScopes("full-access") }),
      );
    }),
  );

  it.effect("401 is unauthenticated, one attempt", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(() => new Response("", { status: 401 }));
      const tickets = yield* service;
      assert.strictEqual(
        yield* reasonOf(tickets.setStage(owner, "JKLM-595", 7)),
        "unauthenticated",
      );
      assert.strictEqual(yield* reasonOf(tickets.get("JKLM-595")), "unauthenticated");
      assert.strictEqual(requests.length, 2);
    }),
  );

  it.effect("malformed codes never reach a request", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(putThenRead({}));
      const tickets = yield* service;
      assert.strictEqual(yield* reasonOf(tickets.get("JKLM-1/../../projects")), "invalid");
      assert.strictEqual(
        yield* reasonOf(tickets.updateTicket({ code: "JKLM-1?x=1", stage: 6 })),
        "invalid",
      );
      assert.strictEqual(
        yield* reasonOf(
          tickets.createSubtask(owner, { parentCode: "../tasks", title: "t", type: 1, scope: "" }),
        ),
        "invalid",
      );
      assert.strictEqual(requests.length, 0);
    }),
  );

  it.effect("a time entry sends the code as task_id and every value as a string", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer(() =>
        Response.json({ success: true, data: { id: 7 } }),
      );
      const result = yield* (yield* service).addTimeEntry(owner, {
        code: " jklm-595 ",
        hours: 1.505,
        description: " Delivered the ticket service. ",
      });
      assert.strictEqual(result.outcome, "confirmed");
      assert.strictEqual(requests[0]?.url, "https://invoyer.cloud/api/time-entries");
      assert.deepStrictEqual(requests[0]?.body, {
        task_id: "JKLM-595",
        time: "1.51",
        description: "Delivered the ticket service.",
      });
    }),
  );

  it.effect("a 200 that does not say it worked is not_confirmed", () =>
    Effect.gen(function* () {
      const { service } = fakeInvoyer(() => Response.json({}));
      const result = yield* (yield* service).addTimeEntry(owner, {
        code: "JKLM-595",
        hours: 1,
        description: "x",
      });
      assert.strictEqual(result.outcome, "not_confirmed");
    }),
  );

  it.effect("a subtask Invoyer filed at top level is not_confirmed", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer((seen) =>
        seen.method === "POST"
          ? Response.json({ success: true, data: { ticket_id: "JKLM-700", title: "Sub" } })
          : Response.json({ data: { ...TASK, ticket_id: "JKLM-700", title: "Sub", parent: null } }),
      );
      const result = yield* (yield* service).createSubtask(owner, {
        parentCode: "JKLM-595",
        title: "Sub",
        type: 1,
        scope: "",
      });
      assert.strictEqual(result.outcome, "not_confirmed");
      assert.strictEqual(requests[0]?.url, "https://invoyer.cloud/api/tasks/JKLM-595/subtasks");
    }),
  );

  const comment = (id: unknown, over: Record<string, unknown> = {}) => ({
    id,
    body: "<p>x</p>",
    author: { id: 1, name: "Alex" },
    created_at: "2026-12-18T10:00:00Z",
    is_internal: false,
    author_type: "user",
    ...over,
  });
  const commentsPage = (data: ReadonlyArray<unknown>, page = 1, last = 1) =>
    Response.json({ data, meta: { current_page: page, last_page: last, total: data.length } });

  it.effect("a posted comment is confirmed by the id Invoyer returned, and by nothing else", () =>
    Effect.gen(function* () {
      const post = (id: unknown, shown: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          const { service } = fakeInvoyer((seen) =>
            seen.method === "POST"
              ? Response.json({ success: true, data: { id } })
              : commentsPage(shown),
          );
          return yield* (yield* service).postComment(owner, "JKLM-595", "<p>x</p>");
        });
      const outcome = (id: unknown, shown: ReadonlyArray<unknown>) =>
        post(id, shown).pipe(Effect.map((result) => result.outcome));
      assert.strictEqual(yield* outcome(42, [comment(41), comment(42)]), "confirmed");
      // The same words under another id are an earlier comment, not this one.
      assert.strictEqual(yield* outcome(42, [comment(41)]), "not_confirmed");
      // Neither an unreadable neighbour nor an unreadable own comment hides its id.
      assert.strictEqual(
        yield* outcome(42, [comment(41, { body: {} }), "?", null, comment(42)]),
        "confirmed",
      );
      assert.strictEqual(yield* outcome(42, [comment(42, { body: {} })]), "confirmed");
      assert.strictEqual(yield* outcome("42", [comment(42)]), "confirmed");
      // Rows without an id get a stand-in one; an answer's odd id must never meet it.
      assert.strictEqual(yield* outcome(-1, [comment(null)]), "not_confirmed");
      assert.strictEqual(yield* outcome(null, [comment(null)]), "not_confirmed");
    }),
  );

  it.effect("a read-back that fails says so instead of denying the comment", () =>
    Effect.gen(function* () {
      const { service, requests } = fakeInvoyer((seen) =>
        seen.method === "POST"
          ? Response.json({ success: true, data: { id: 42 } })
          : new Response("down", { status: 500 }),
      );
      const result = yield* (yield* service).postComment(owner, "JKLM-595", "<p>x</p>");
      assert.strictEqual(result.outcome, "not_confirmed");
      assert.include(result.message, "could not be read back");
      assert.strictEqual(requests.filter((seen) => seen.method === "POST").length, 1);
    }),
  );

  it.effect("the thread marks a comment it cannot show and keeps the others", () =>
    Effect.gen(function* () {
      const { service } = fakeInvoyer(() =>
        commentsPage([comment(41, { author: null }), comment(42, { body: 5 })]),
      );
      const { comments } = yield* (yield* service).comments("JKLM-595");
      assert.deepStrictEqual(comments, [
        {
          id: 41,
          body: "<p>x</p>",
          authorName: "",
          createdAt: "2026-12-18T10:00:00Z",
          internal: false,
        },
        {
          id: 42,
          body: "",
          authorName: "",
          createdAt: "2026-12-18T10:00:00Z",
          internal: false,
          unreadable: true,
        },
      ]);
    }),
  );

  it.effect("today reads the confirmation only for stages 5–8", () =>
    Effect.gen(function* () {
      const confirmed =
        "<h2>CURRENT STATE</h2><p>Authorization: Coding-start confirmation: Confirmed; plan</p>";
      const pending = "<h2>CURRENT STATE</h2><p>Authorization: Pending</p>";
      const planned = (code: string, stage: number) => ({
        is_finished: false,
        ticket: {
          ticket_id: code,
          title: code,
          internal_stage: stage,
          created_at: "2026-12-21",
          updated_at: "2026-12-21",
        },
      });
      const { service, requests } = fakeInvoyer((seen) => {
        if (seen.url.includes("/schedule/")) {
          return Response.json({
            data: {
              date: "2026-12-21",
              tickets: [
                planned("AA-1", 4),
                planned("BB-1", 5),
                planned("CC-1", 7),
                planned("DD-1", 9),
              ],
            },
          });
        }
        const code = seen.url.split("/").at(-1);
        return code === "CC-1"
          ? new Response("down", { status: 500 })
          : Response.json({
              data: {
                ...TASK,
                ticket_id: code,
                internal_description: code === "BB-1" ? confirmed : pending,
              },
            });
      });
      const tickets = yield* service;
      const today = yield* tickets.today("2026-12-21");
      assert.deepStrictEqual(
        today.map((ticket) => [ticket.code, ticket.authorizationConfirmed]),
        [
          ["AA-1", false],
          ["BB-1", true],
          // An unreadable handoff leaves the confirmation unknown.
          ["CC-1", undefined],
          ["DD-1", false],
        ],
      );
      assert.deepStrictEqual(
        requests
          .filter((seen) => seen.url.includes("/api/tasks/"))
          .map((seen) => seen.url.split("/").at(-1))
          .toSorted(),
        ["BB-1", "CC-1"],
      );
      // Within a minute the handoffs are not read again; after it they are.
      const reads = () => requests.filter((seen) => seen.url.includes("/api/tasks/")).length;
      yield* tickets.today("2026-12-21");
      assert.strictEqual(reads(), 2);
      yield* TestClock.adjust("61 seconds");
      yield* tickets.today("2026-12-21");
      assert.strictEqual(reads(), 4);
    }),
  );

  it.effect(
    "knows from its last reading that a ticket is shipped, and says when that changes",
    () =>
      Effect.gen(function* () {
        const task = { ...TASK, internal_stage: 6 };
        const tickets = yield* fakeInvoyer(() => Response.json({ data: task })).service;
        const heard = yield* Queue.unbounded<void>();
        yield* Stream.runForEach(tickets.shippedChanges, () => Queue.offer(heard, undefined)).pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        const readAt = Effect.fnUntraced(function* (stage: number) {
          task.internal_stage = stage;
          yield* tickets.get("JKLM-595");
          return (yield* tickets.shipped("JKLM-595"))?.stage ?? null;
        });
        assert.isNull(yield* tickets.shipped("JKLM-595"));
        assert.isNull(yield* readAt(10));
        assert.strictEqual(yield* readAt(11), 11);
        yield* Queue.take(heard);
        assert.strictEqual(yield* readAt(11), 11);
        assert.isNull(yield* readAt(8));
        yield* Queue.take(heard);
        assert.strictEqual(yield* Queue.size(heard), 0, "only when it does");
        assert.isNull(yield* readAt(13));
      }).pipe(Effect.scoped),
  );

  it.effect("knows the stage it wrote also when Invoyer can't be read after that", () =>
    Effect.gen(function* () {
      const task = { ...TASK, internal_stage: 11 };
      let isDown = false;
      const tickets = yield* fakeInvoyer(({ method }) =>
        method === "PUT"
          ? Response.json({ success: true, data: null })
          : isDown
            ? new Response("down", { status: 500 })
            : Response.json({ data: task }),
      ).service;
      yield* tickets.get("JKLM-595");
      assert.isNotNull(yield* tickets.shipped("JKLM-595"));
      isDown = true;
      const { outcome } = yield* tickets.setStage(owner, "JKLM-595", 8);
      assert.strictEqual(outcome, "not_confirmed");
      assert.isNull(yield* tickets.shipped("JKLM-595"));
    }),
  );

  it.effect("get parses the handoff", () =>
    Effect.gen(function* () {
      const { service } = fakeInvoyer(() => Response.json({ data: TASK }));
      const detail = yield* (yield* service).get("JKLM-595");
      assert.strictEqual(detail.handoff.nextAction, "merge U3");
    }),
  );
});

describe("commentHtml", () => {
  it("escapes markup and makes one paragraph per line", () => {
    assert.strictEqual(
      TicketService.commentHtml('Hello,\n\n  <b>all</b> & "well" '),
      "<p>Hello,</p><p>&lt;b&gt;all&lt;/b&gt; &amp; &quot;well&quot;</p>",
    );
  });
});
