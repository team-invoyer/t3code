import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as InvoyerApi from "./InvoyerApi.ts";
import COMMENTS from "./fixtures/comments.json" with { type: "json" };
import TASK from "./fixtures/task-INVR-595.json" with { type: "json" };

interface Seen {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** Answers every request with `answer`; `null` never answers. */
function fakeInvoyer(answer: ((seen: Seen) => Response) | null) {
  const requests: Seen[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const seen = { url: request.url, headers: request.headers };
      requests.push(seen);
      return answer === null
        ? Effect.never
        : Effect.sync(() => HttpClientResponse.fromWeb(request, answer(seen)));
    }),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: {
        get: () => Effect.succeedSome({ token: "inv_secret", fields: {} }),
      },
    }),
  );
  const api = InvoyerApi.make.pipe(Effect.provide(Layer.merge(http, host)));
  return { api, requests };
}

const reasonOf = <A>(effect: Effect.Effect<A, { readonly reason: string }>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error.reason));

describe("InvoyerApi", () => {
  it.effect("normalizes task codes", () =>
    Effect.gen(function* () {
      const { api, requests } = fakeInvoyer(() => Response.json(TASK));
      yield* (yield* api).getTask(" jklm-595 ");
      assert.deepStrictEqual(
        requests.map((seen) => seen.url),
        ["https://invoyer.cloud/api/tasks/JKLM-595"],
      );
    }),
  );

  it.effect("rejects malformed codes", () =>
    Effect.gen(function* () {
      const { api, requests } = fakeInvoyer(() => Response.json(TASK));
      const invoyer = yield* api;
      assert.strictEqual(yield* reasonOf(invoyer.getTask("JKLM-1/../../projects")), "failed");
      assert.strictEqual(yield* reasonOf(invoyer.getTask("not a code")), "failed");
      assert.strictEqual(yield* reasonOf(invoyer.getComments("JKLM-1?x=1", 1)), "failed");
      assert.strictEqual(requests.length, 0);
    }),
  );

  it.effect("sends bearer, accept json and a user agent", () =>
    Effect.gen(function* () {
      const { api, requests } = fakeInvoyer(() => Response.json(TASK));
      yield* (yield* api).getTask("JKLM-595");
      const [seen] = requests;
      assert.strictEqual(seen?.headers["authorization"], "Bearer inv_secret");
      assert.strictEqual(seen?.headers["accept"], "application/json");
      assert.strictEqual(seen?.headers["user-agent"], "Resolver");
    }),
  );

  it.effect("decodes a task", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() => Response.json(TASK));
      const task = yield* (yield* api).getTask("JKLM-595");
      assert.strictEqual(task.ticket_id, "JKLM-595");
      assert.strictEqual(task.internal_stage, 3);
      assert.strictEqual(task.project?.id, 15);
    }),
  );

  it.effect("empty data is not-found", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() => Response.json({ success: true, data: [] }));
      assert.strictEqual(yield* reasonOf((yield* api).getTask("JKLM-595")), "not-found");
    }),
  );

  it.effect("404 is not-found", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() => Response.json({ message: "Not found" }, { status: 404 }));
      assert.strictEqual(yield* reasonOf((yield* api).getTask("JKLM-595")), "not-found");
    }),
  );

  it.effect("401 is unauthenticated, one attempt", () =>
    Effect.gen(function* () {
      const { api, requests } = fakeInvoyer(() =>
        Response.json({ message: "Unauthenticated." }, { status: 401 }),
      );
      assert.strictEqual(yield* reasonOf((yield* api).getTask("JKLM-595")), "unauthenticated");
      assert.strictEqual(requests.length, 1);
    }),
  );

  it.effect("times out after 15 s", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(null);
      const fiber = yield* reasonOf((yield* api).getTask("JKLM-595")).pipe(Effect.forkChild);
      yield* TestClock.adjust("14 seconds");
      assert.isUndefined(fiber.pollUnsafe());
      yield* TestClock.adjust("1 second");
      assert.strictEqual(yield* Fiber.join(fiber), "failed");
    }),
  );

  const [KNOWN] = COMMENTS.data;
  const commentsOf = (data: ReadonlyArray<unknown>) =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() => Response.json({ ...COMMENTS, data }));
      return (yield* (yield* api).getComments("JKLM-595", 1)).comments;
    });

  it.effect("reads comments with a null author, name or body, a 0/1 flag and no extra fields", () =>
    Effect.gen(function* () {
      const { author_type: _type, ...bare } = KNOWN!;
      const comments = yield* commentsOf([
        { ...bare, id: 1, author: null },
        { ...bare, id: 2, author: { name: null } },
        { ...bare, id: 3, body: null, is_internal: 1 },
        { ...bare, id: 4, is_internal: 0 },
      ]);
      assert.deepStrictEqual(
        comments.map(({ id, content }) => [
          id,
          content?.authorName,
          content?.body === "",
          content?.internal,
        ]),
        [
          [1, null, false, false],
          [2, null, false, false],
          [3, "Demo Client", true, true],
          [4, "Demo Client", false, false],
        ],
      );
    }),
  );

  it.effect("a comment without a date keeps its text; a hidden one keeps its date", () =>
    Effect.gen(function* () {
      const comments = yield* commentsOf([
        { ...KNOWN, created_at: null },
        { ...KNOWN, body: 5 },
      ]);
      assert.deepStrictEqual(
        comments.map(({ createdAt, content }) => [createdAt, content?.authorName]),
        [
          ["", "Demo Client"],
          [KNOWN!.created_at, undefined],
        ],
      );
    }),
  );

  it.effect("the page numbers alone are read from meta", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() =>
        Response.json({ data: [KNOWN], meta: { current_page: 1, last_page: 2, total: 60 } }),
      );
      const page = yield* (yield* api).getComments("JKLM-595", 1);
      assert.strictEqual(page.nextPage, 2);
      assert.strictEqual(page.total, 60);
    }),
  );

  it.effect(
    "an unreadable comment keeps its place and id, and logs the field, never the text",
    () =>
      Effect.gen(function* () {
        const logs: string[] = [];
        const comments = yield* commentsOf([
          KNOWN,
          { ...KNOWN, id: 7, body: { secret: "client text" } },
          { ...KNOWN, id: "8" },
          { ...KNOWN, id: null },
          "client text",
        ]).pipe(
          Effect.provide(
            Logger.layer([Logger.make(({ message }) => logs.push(JSON.stringify(message)))]),
          ),
        );
        assert.deepStrictEqual(
          comments.map(({ id, content }) => [id, content !== null]),
          [
            [9101, true],
            [7, false],
            // Invoyer's id as text is still that id.
            [8, true],
            // No id of its own: a stand-in no real id can equal.
            [-1_003, true],
            [-1_004, false],
          ],
        );
        assert.strictEqual(logs.length, 2);
        assert.include(logs[0], '"body"');
        assert.notInclude(logs.join(), "client text");
      }),
  );
});
