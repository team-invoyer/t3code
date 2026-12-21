import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as InvoyerApi from "./InvoyerApi.ts";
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
      yield* (yield* api).getTask(" invr-595 ");
      assert.deepStrictEqual(
        requests.map((seen) => seen.url),
        ["https://invoyer.cloud/api/tasks/INVR-595"],
      );
    }),
  );

  it.effect("rejects malformed codes", () =>
    Effect.gen(function* () {
      const { api, requests } = fakeInvoyer(() => Response.json(TASK));
      const invoyer = yield* api;
      assert.strictEqual(yield* reasonOf(invoyer.getTask("INVR-1/../../projects")), "failed");
      assert.strictEqual(yield* reasonOf(invoyer.getTask("not a code")), "failed");
      assert.strictEqual(yield* reasonOf(invoyer.getComments("INVR-1?x=1", 1)), "failed");
      assert.strictEqual(requests.length, 0);
    }),
  );

  it.effect("sends bearer, accept json and a user agent", () =>
    Effect.gen(function* () {
      const { api, requests } = fakeInvoyer(() => Response.json(TASK));
      yield* (yield* api).getTask("INVR-595");
      const [seen] = requests;
      assert.strictEqual(seen?.headers["authorization"], "Bearer inv_secret");
      assert.strictEqual(seen?.headers["accept"], "application/json");
      assert.strictEqual(seen?.headers["user-agent"], "Resolver");
    }),
  );

  it.effect("decodes a task", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() => Response.json(TASK));
      const task = yield* (yield* api).getTask("INVR-595");
      assert.strictEqual(task.ticket_id, "INVR-595");
      assert.strictEqual(task.internal_stage, 3);
      assert.strictEqual(task.project?.id, 15);
    }),
  );

  it.effect("empty data is not-found", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() => Response.json({ success: true, data: [] }));
      assert.strictEqual(yield* reasonOf((yield* api).getTask("INVR-595")), "not-found");
    }),
  );

  it.effect("404 is not-found", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(() => Response.json({ message: "Not found" }, { status: 404 }));
      assert.strictEqual(yield* reasonOf((yield* api).getTask("INVR-595")), "not-found");
    }),
  );

  it.effect("401 is unauthenticated, one attempt", () =>
    Effect.gen(function* () {
      const { api, requests } = fakeInvoyer(() =>
        Response.json({ message: "Unauthenticated." }, { status: 401 }),
      );
      assert.strictEqual(yield* reasonOf((yield* api).getTask("INVR-595")), "unauthenticated");
      assert.strictEqual(requests.length, 1);
    }),
  );

  it.effect("times out after 15 s", () =>
    Effect.gen(function* () {
      const { api } = fakeInvoyer(null);
      const fiber = yield* reasonOf((yield* api).getTask("INVR-595")).pipe(Effect.forkChild);
      yield* TestClock.adjust("14 seconds");
      assert.isUndefined(fiber.pollUnsafe());
      yield* TestClock.adjust("1 second");
      assert.strictEqual(yield* Fiber.join(fiber), "failed");
    }),
  );
});
