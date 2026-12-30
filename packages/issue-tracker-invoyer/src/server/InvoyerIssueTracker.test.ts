import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as InvoyerApi from "./InvoyerApi.ts";
import * as InvoyerIssueTracker from "./InvoyerIssueTracker.ts";
import COMMENTS from "./fixtures/comments.json" with { type: "json" };
import SCHEDULE from "./fixtures/schedule.json" with { type: "json" };
import TASK from "./fixtures/task-INVR-595.json" with { type: "json" };

/** Answers each request by its path; anything else is a 404. `paths` keep the query. */
function fakeInvoyer(answers: Record<string, () => Response>) {
  const paths: string[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const path = new URL(request.url).pathname;
        const query = new URLSearchParams(
          request.urlParams.params.flatMap(([key, value]) =>
            typeof value === "string" ? [[key, value]] : [],
          ),
        ).toString();
        paths.push(query === "" ? path : `${path}?${query}`);
        const answer =
          answers[path.replace(/\d{4}-\d{2}-\d{2}$/u, "<date>")] ??
          answers[path] ??
          (() => Response.json({}, { status: 404 }));
        return HttpClientResponse.fromWeb(request, answer());
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: {
        get: () => Effect.succeedSome({ token: "inv_secret", fields: {} }),
      },
    }),
  );
  const tracker = InvoyerIssueTracker.make.pipe(
    Effect.provide(InvoyerApi.layer.pipe(Layer.provide(Layer.merge(http, host)))),
  );
  return { tracker, paths };
}

const target = { cwd: "/w", host: "invoyer.cloud", scope: "today", key: "JKLM-595" };
const listInput = {
  ...target,
  state: "all",
  involvement: "all",
  limit: 30,
  sort: "updated",
} as const;

describe("InvoyerIssueTracker", () => {
  it.effect("capabilities are read-only", () =>
    Effect.gen(function* () {
      const tracker = yield* fakeInvoyer({}).tracker;
      const { capabilities } = tracker;
      for (const write of [
        "create",
        "edit",
        "comment",
        "labels",
        "assignees",
        "reactions",
        "internalComments",
      ] as const) {
        assert.isFalse(capabilities[write], write);
      }
      assert.isUndefined(tracker.create);
      assert.isUndefined(tracker.comment);
      assert.isUndefined(tracker.setState);
      assert.isUndefined(tracker.update);
      assert.isUndefined(tracker.setReaction);
    }),
  );

  it.effect("maps non-JSON response to failed", () =>
    Effect.gen(function* () {
      const html = (status: number) => () =>
        new Response("<html><body>Down for maintenance</body></html>", {
          status,
          headers: { "content-type": "text/html" },
        });
      for (const status of [503, 200]) {
        const tracker = yield* fakeInvoyer({
          "/api/tasks/JKLM-595": html(status),
          "/api/tasks/JKLM-595/comments": html(status),
        }).tracker;
        // A defect would escape `flip` and fail the test.
        const error = yield* Effect.flip(tracker.getIssue(target));
        assert.strictEqual(error.reason, "failed", `HTTP ${status}`);
      }
    }),
  );

  it.effect("rate-limited carries retryAt", () =>
    Effect.gen(function* () {
      const tracker = yield* fakeInvoyer({
        "/api/tasks/JKLM-595": () =>
          new Response("", { status: 429, headers: { "retry-after": "30" } }),
      }).tracker;
      const error = yield* Effect.flip(tracker.getIssue(target));
      assert.strictEqual(error.reason, "rate-limited");
      // The test clock starts at zero.
      assert.strictEqual(error.retryAt, 30_000);
    }),
  );

  it.effect("getIssue lists 13 stages in order", () =>
    Effect.gen(function* () {
      const { tracker, paths } = fakeInvoyer({
        "/api/tasks/JKLM-595": () => Response.json(TASK),
        "/api/tasks/JKLM-595/comments": () => Response.json(COMMENTS),
      });
      const issue = yield* (yield* tracker).getIssue({ ...target, key: " jklm-595 " });
      const names = issue.states.map((state) => state.name);
      assert.strictEqual(names.length, 13);
      assert.strictEqual(names[0], "Not started");
      assert.strictEqual(names[11], "Verified live");
      assert.strictEqual(names[12], "Blocked");
      assert.strictEqual(issue.state.name, "Spec approved");
      assert.strictEqual(issue.displayKey, "JKLM-595");
      assert.strictEqual(issue.body, TASK.data.scope);
      assert.deepStrictEqual(issue.viewerPermissions, {
        setState: false,
        comment: false,
        edit: false,
        labels: false,
        assignees: false,
      });
      assert.deepStrictEqual(
        issue.comments.map((comment) => [comment.id, comment.author?.login, comment.internal]),
        [
          ["9101", "Demo Client", undefined],
          ["9102", "Alex", undefined],
        ],
      );
      assert.strictEqual(issue.comments[0]?.body, "<p>Pricing looks right on staging, thanks.</p>");
      assert.strictEqual(issue.comments[0]?.createdAt, "2026-12-04T09:15:00.000000Z");
      assert.strictEqual(issue.commentCount, 2);
      assert.isNull(issue.commentsCursor);
      assert.sameMembers(paths, ["/api/tasks/JKLM-595", "/api/tasks/JKLM-595/comments?page=1"]);
    }),
  );

  it.effect("listIssues returns today's plan", () =>
    Effect.gen(function* () {
      const { tracker, paths } = fakeInvoyer({
        "/api/v1/schedule/<date>": () => Response.json(SCHEDULE),
      });
      const invoyer = yield* tracker;
      const page = yield* invoyer.listIssues(listInput);
      assert.deepStrictEqual(
        page.items.map((item) => [item.displayKey, item.state.name]),
        [
          ["DEMO-002", "In development"],
          ["DEMO-001", "Not started"],
        ],
      );
      assert.isNull(page.nextCursor);
      assert.match(paths[0] ?? "", /^\/api\/v1\/schedule\/\d{4}-\d{2}-\d{2}$/u);

      const otherProject = yield* invoyer.listIssues({ ...listInput, scope: "15" });
      assert.deepStrictEqual(otherProject.items, []);
    }),
  );

  it.effect("pages comments with meta", () =>
    Effect.gen(function* () {
      const page = (current: number, data: ReadonlyArray<unknown>) => () =>
        Response.json({
          ...COMMENTS,
          data,
          meta: { current_page: current, last_page: 2, per_page: 1, total: 2 },
        });
      const first = fakeInvoyer({
        "/api/tasks/JKLM-595": () => Response.json(TASK),
        "/api/tasks/JKLM-595/comments": page(1, [{ ...COMMENTS.data[0], is_internal: true }]),
      });
      const issue = yield* (yield* first.tracker).getIssue(target);
      assert.strictEqual(issue.commentsCursor, "2");
      assert.isTrue(issue.comments[0]?.internal);

      const second = fakeInvoyer({
        "/api/tasks/JKLM-595/comments": page(2, [COMMENTS.data[1]]),
      });
      const rest = yield* (yield* second.tracker).getComments({ ...target, cursor: "2" });
      assert.deepStrictEqual(
        rest.comments.map((comment) => comment.id),
        ["9102"],
      );
      assert.isNull(rest.nextCursor);
      assert.deepStrictEqual(second.paths, ["/api/tasks/JKLM-595/comments?page=2"]);
    }),
  );

  it.effect("a comment that cannot be read is named as such, the rest still load", () =>
    Effect.gen(function* () {
      const tracker = yield* fakeInvoyer({
        "/api/tasks/JKLM-595/comments": () =>
          Response.json({
            ...COMMENTS,
            data: [
              { ...COMMENTS.data[0], author: null },
              { ...COMMENTS.data[1], body: 5 },
            ],
          }),
      }).tracker;
      const { comments } = yield* tracker.getComments({ ...target, cursor: "1" });
      assert.deepStrictEqual(
        comments.map((comment) => [comment.id, comment.author, comment.body]),
        [
          ["9101", null, "<p>Pricing looks right on staging, thanks.</p>"],
          ["9102", null, "This comment can't be shown. Open it in Invoyer."],
        ],
      );
    }),
  );

  it.effect("an https deeplink is the issue url, anything else falls back to the origin", () =>
    Effect.gen(function* () {
      const withLink = (deeplink: string) =>
        fakeInvoyer({
          "/api/tasks/JKLM-595": () => Response.json({ ...TASK, data: { ...TASK.data, deeplink } }),
          "/api/tasks/JKLM-595/comments": () => Response.json(COMMENTS),
        }).tracker.pipe(Effect.flatMap((tracker) => tracker.getIssue(target)));
      assert.strictEqual(
        (yield* withLink("https://invoyer.cloud/t/42")).url,
        "https://invoyer.cloud/t/42",
      );
      assert.strictEqual(
        (yield* withLink("https://evil.example/t/42")).url,
        "https://invoyer.cloud/",
      );

      // Schedule rows carry only `invoyer://tickets/<uuid>`.
      const listed = yield* fakeInvoyer({
        "/api/v1/schedule/<date>": () => Response.json(SCHEDULE),
      }).tracker.pipe(Effect.flatMap((tracker) => tracker.listIssues(listInput)));
      assert.deepStrictEqual(
        listed.items.map((item) => item.url),
        ["https://invoyer.cloud/", "https://invoyer.cloud/"],
      );
    }),
  );
});
