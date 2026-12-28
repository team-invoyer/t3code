import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import {
  HARNESS_QUESTIONS_WS_METHODS as M,
  HarnessQuestionsRpcs,
} from "@t3tools/contracts/harnessQuestions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { harnessQuestionsRpcHandlers, listAskedQuestions } from "./askedQuestions.ts";

const layerStore = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const driver = ProviderDriverKind.make("claudeAgent");
const providerInstanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId: providerInstanceId, model: "claude-opus-5-6" };
const projectId = ProjectId.make("project:questions");
const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-12-22T10:${String(minute).padStart(2, "0")}:00.000Z`);
const iso = (minute: number) => DateTime.formatIso(at(minute));

const seedThread = Effect.fnUntraced(function* (
  id: string,
  input: { ticket?: string; parent?: string; archived?: true; deleted?: true } = {},
) {
  const threadId = ThreadId.make(id);
  const parentThreadId = input.parent === undefined ? null : ThreadId.make(input.parent);
  yield* (yield* ProjectionStore.ProjectionStoreV2).apply({
    id: EventId.make(`event:thread:${id}`),
    type: "thread.created",
    threadId,
    occurredAt: at(0),
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId,
      title: `Title of ${id}`,
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      ...(input.ticket === undefined
        ? {}
        : {
            issues: [
              invoyerIssueLink({
                code: input.ticket,
                projectId,
                createdBy: "user",
                linkedAt: iso(0),
              }),
            ],
          }),
      lineage: {
        parentThreadId,
        relationshipToParent: parentThreadId === null ? null : "subagent",
        rootThreadId: parentThreadId ?? threadId,
      },
      forkedFrom: null,
      createdAt: at(0),
      updatedAt: at(0),
      archivedAt: input.archived ? at(50) : null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: input.deleted ? at(50) : null,
    },
  });
});

const question = (id: string, text: string) => ({
  id,
  header: "Step",
  question: text,
  options: [
    { label: "Pass", description: "It works" },
    { label: "Feedback", description: "It does not" },
  ],
});

const seedQuestion = Effect.fnUntraced(function* (
  thread: string,
  minute: number,
  questions: ReadonlyArray<ReturnType<typeof question>>,
  outcome: Partial<OrchestrationV2RuntimeRequest> & {
    readonly status: OrchestrationV2RuntimeRequest["status"];
  },
  input: { readonly runId?: RunId; readonly file?: string } = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(thread);
  const nodeId = NodeId.make(`node:${thread}:${minute}`);
  const requestId = RuntimeRequestId.make(`request:${thread}:${minute}`);
  yield* store.apply({
    id: EventId.make(`event:${requestId}`),
    type: "runtime-request.updated",
    threadId,
    nodeId,
    occurredAt: at(minute),
    payload: {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      responseCapability: { type: "message" },
      createdAt: at(minute),
      resolvedAt: outcome.status === "pending" ? null : at(minute + 1),
      ...outcome,
    },
  });
  yield* store.apply({
    id: EventId.make(`event:item:${requestId}`),
    type: "turn-item.updated",
    threadId,
    nodeId,
    driver,
    occurredAt: at(minute),
    payload: {
      id: TurnItemId.make(`item:${requestId}`),
      threadId,
      runId: input.runId ?? null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: minute,
      status: outcome.status === "pending" ? "running" : "completed",
      title: null,
      startedAt: at(minute),
      completedAt: null,
      updatedAt: at(minute),
      type: "user_input_request",
      requestId,
      questions,
      ...(input.file === undefined
        ? {}
        : {
            questionAnswer: {
              requestId,
              answers: outcome.answers ?? {},
              attachmentsByQuestionId: {
                [questions[0]!.id]: [
                  {
                    type: "image",
                    id: ChatAttachmentId.make("shot"),
                    name: input.file,
                    mimeType: "image/png",
                    sizeBytes: 1,
                  },
                ],
              },
            },
          }),
    },
  });
});

const CHROME = "mcp__claude-in-chrome__";
const PICTURE = [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }];

const seedTool = Effect.fnUntraced(function* (
  thread: string,
  ordinal: number,
  input: {
    readonly runId: RunId;
    readonly toolName?: string;
    readonly output?: unknown;
    readonly status?: "completed" | "failed";
  },
) {
  const threadId = ThreadId.make(thread);
  const nodeId = NodeId.make(`node:tool:${thread}:${ordinal}`);
  yield* (yield* ProjectionStore.ProjectionStoreV2).apply({
    id: EventId.make(`event:tool:${thread}:${ordinal}`),
    type: "turn-item.updated",
    threadId,
    nodeId,
    driver,
    occurredAt: at(ordinal),
    payload: {
      id: TurnItemId.make(`shot:${thread}:${ordinal}`),
      threadId,
      runId: input.runId,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: input.status ?? "completed",
      title: null,
      startedAt: at(ordinal),
      completedAt: at(ordinal),
      updatedAt: at(ordinal),
      type: "dynamic_tool",
      toolName: input.toolName ?? `${CHROME}computer`,
      input: { action: "screenshot", tabId: 7 },
      output: input.output ?? PICTURE,
    },
  });
});

const seedStep = (thread: string, minute: number, n: number, runId: RunId) =>
  seedQuestion(
    thread,
    minute,
    [question("one", `smoke-step 1a2b3c4d ${n}/9 Opens?`)],
    { status: "resolved", answers: { one: "Pass" } },
    { runId },
  );

/** The picture of each request, newest first. */
const pictures = (list: Effect.Success<ReturnType<typeof listAskedQuestions>>) =>
  list.rows.map((row) => [String(row.requestId), row.pictureItemId ?? null]);

const summary = (list: Effect.Success<ReturnType<typeof listAskedQuestions>>) =>
  list.rows.map((row) => [String(row.requestId), row.status, row.answers, row.answeredAt]);

describe("asked questions", () => {
  it.effect("lists every session's questions newest first, with who asked and the answer", () =>
    Effect.gen(function* () {
      yield* seedThread("a", { ticket: "INVR-595" });
      yield* seedThread("b", { parent: "a" });
      yield* seedThread("archived", { archived: true });
      yield* seedThread("deleted", { ticket: "INVR-1", deleted: true });
      const step = question("Step one works?", "Step one works?");
      yield* seedQuestion("a", 1, [step], {
        status: "resolved",
        answers: { "Step one works?": "Pass" },
      });
      yield* seedQuestion("b", 3, [step], { status: "pending" });
      yield* seedQuestion("archived", 5, [step], {
        status: "resolved",
        answers: { "Step one works?": "Feedback" },
      });
      yield* seedQuestion("deleted", 7, [step], {
        status: "resolved",
        answers: { "Step one works?": "Pass" },
      });

      assert.deepEqual(yield* listAskedQuestions({}), {
        truncated: false,
        rows: [
          {
            threadId: ThreadId.make("archived"),
            threadTitle: "Title of archived",
            ticketCode: null,
            requestId: RuntimeRequestId.make("request:archived:5"),
            status: "answered",
            askedAt: iso(5),
            questions: [
              {
                id: "Step one works?",
                header: "Step",
                question: "Step one works?",
                options: ["Pass", "Feedback"],
              },
            ],
            answers: { "Step one works?": "Feedback" },
            answeredAt: iso(6),
          },
          {
            threadId: ThreadId.make("b"),
            threadTitle: "Title of b",
            // A sub-session without its own code works on its parent's ticket.
            ticketCode: "INVR-595",
            requestId: RuntimeRequestId.make("request:b:3"),
            status: "pending",
            askedAt: iso(3),
            questions: [
              {
                id: "Step one works?",
                header: "Step",
                question: "Step one works?",
                options: ["Pass", "Feedback"],
              },
            ],
            answers: null,
            answeredAt: null,
          },
          {
            threadId: ThreadId.make("a"),
            threadTitle: "Title of a",
            ticketCode: "INVR-595",
            requestId: RuntimeRequestId.make("request:a:1"),
            status: "answered",
            askedAt: iso(1),
            questions: [
              {
                id: "Step one works?",
                header: "Step",
                question: "Step one works?",
                options: ["Pass", "Feedback"],
              },
            ],
            answers: { "Step one works?": "Pass" },
            answeredAt: iso(2),
          },
        ],
      });
    }).pipe(Effect.provide(layerStore)),
  );

  it.effect("never calls a question answered that the owner did not answer", () =>
    Effect.gen(function* () {
      yield* seedThread("a");
      const one = question("one", "First?");
      const two = question("two", "Second?");
      yield* seedQuestion("a", 1, [one], { status: "expired" });
      yield* seedQuestion("a", 3, [one], { status: "cancelled" });
      // What dismissing a question stores.
      yield* seedQuestion("a", 5, [one], { status: "resolved", decision: "cancel" });
      yield* seedQuestion("a", 7, [one], { status: "resolved", answers: {} });
      yield* seedQuestion("a", 9, [one, two], { status: "resolved", answers: { two: "Pass" } });
      yield* seedQuestion("a", 11, [one, two], {
        status: "resolved",
        // Claude keys answers by the question's text; several picks arrive as a list.
        answers: { "First?": ["Pass", "Feedback"], two: "" },
      });
      yield* seedQuestion(
        "a",
        13,
        [one],
        { status: "resolved", answers: { one: "" } },
        { file: "broken.png" },
      );

      assert.deepEqual(summary(yield* listAskedQuestions({})), [
        ["request:a:13", "answered", { one: "broken.png" }, iso(14)],
        ["request:a:11", "answered", { one: "Pass, Feedback", two: "" }, iso(12)],
        ["request:a:9", "answered", { two: "Pass" }, iso(10)],
        ["request:a:7", "closed", null, null],
        ["request:a:5", "closed", null, null],
        ["request:a:3", "closed", null, null],
        ["request:a:1", "closed", null, null],
      ]);
    }).pipe(Effect.provide(layerStore)),
  );

  it.effect("leaves out questions of a turn that was undone", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* seedThread("a");
      for (const [ordinal, status] of [
        [1, "completed"],
        [2, "rolled_back"],
      ] as const) {
        const runId = RunId.make(`run:${ordinal}`);
        const nodeId = NodeId.make(`node:run:${ordinal}`);
        yield* store.apply({
          id: EventId.make(`event:${runId}`),
          type: "run.created",
          threadId: ThreadId.make("a"),
          runId,
          nodeId,
          driver,
          occurredAt: at(0),
          payload: {
            id: runId,
            threadId: ThreadId.make("a"),
            ordinal,
            providerInstanceId,
            modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make(`message:${ordinal}`),
            rootNodeId: nodeId,
            activeAttemptId: null,
            status,
            requestedAt: at(0),
            startedAt: at(0),
            completedAt: at(0),
            checkpointId: null,
            contextHandoffId: null,
          },
        });
        yield* seedQuestion(
          "a",
          ordinal,
          [question("one", "First?")],
          { status: "resolved", answers: { one: "Pass" } },
          { runId },
        );
      }
      assert.deepEqual(
        (yield* listAskedQuestions({})).rows.map((row) => String(row.requestId)),
        ["request:a:1"],
      );
    }).pipe(Effect.provide(layerStore)),
  );

  it.effect("filters by session and by text, and says when older ones are cut off", () =>
    Effect.gen(function* () {
      yield* seedThread("a");
      yield* seedThread("b");
      const step = question("one", "smoke-step 1a2b3c4d 1/2 Opens?");
      const pending = { status: "pending" } as const;
      yield* seedQuestion("a", 1, [step], pending);
      yield* seedQuestion("a", 3, [question("one", "Which colour?")], pending);
      yield* seedQuestion("b", 5, [step], pending);
      const ids = (input: Parameters<typeof listAskedQuestions>[0]) =>
        listAskedQuestions(input).pipe(
          Effect.map((list) => [list.rows.map((row) => String(row.requestId)), list.truncated]),
        );

      assert.deepEqual(yield* ids({ contains: "smoke-" }), [["request:b:5", "request:a:1"], false]);
      assert.deepEqual(yield* ids({ threadId: ThreadId.make("a") }), [
        ["request:a:3", "request:a:1"],
        false,
      ]);
      assert.deepEqual(yield* ids({ threadId: ThreadId.make("a"), contains: "smoke-" }), [
        ["request:a:1"],
        false,
      ]);
      assert.deepEqual(yield* ids({ limit: 2 }), [["request:b:5", "request:a:3"], true]);
      assert.deepEqual(yield* ids({ limit: 3 }), [
        ["request:b:5", "request:a:3", "request:a:1"],
        false,
      ]);
      assert.deepEqual(yield* ids({ threadId: ThreadId.make("none") }), [[], false]);
    }).pipe(Effect.provide(layerStore)),
  );

  it.effect("gives a testing step the last Chrome picture taken since the step before it", () =>
    Effect.gen(function* () {
      const runId = RunId.make("run:1");
      yield* seedThread("a");
      yield* seedThread("b");
      yield* seedTool("a", 1, { runId });
      yield* seedTool("a", 2, { runId, output: [{ type: "text", text: "Clicked" }] });
      yield* seedStep("a", 3, 1, runId);
      yield* seedTool("a", 4, { runId });
      yield* seedTool("a", 5, { runId, toolName: `${CHROME}browser_batch` });
      yield* seedTool("a", 6, { runId, status: "failed" });
      yield* seedTool("a", 7, { runId, toolName: "mcp__t3-code__device_screenshot" });
      yield* seedStep("a", 8, 2, runId);
      // Another turn's and another chat's picture, at places that would fit step 3.
      yield* seedTool("a", 9, { runId: RunId.make("run:2") });
      yield* seedTool("b", 9, { runId });
      yield* seedStep("a", 10, 3, runId);
      yield* seedTool("a", 11, { runId });
      yield* seedQuestion(
        "a",
        12,
        [question("one", "Which colour?")],
        { status: "pending" },
        {
          runId,
        },
      );
      yield* seedStep("a", 13, 4, runId);

      assert.deepEqual(pictures(yield* listAskedQuestions({ threadId: ThreadId.make("a") })), [
        ["request:a:13", "shot:a:11"],
        ["request:a:12", null],
        ["request:a:10", null],
        ["request:a:8", "shot:a:5"],
        ["request:a:3", "shot:a:1"],
      ]);
    }).pipe(Effect.provide(layerStore)),
  );

  it.effect("shows no picture for a step that may only have another step's", () =>
    Effect.gen(function* () {
      const [first, second] = [RunId.make("run:1"), RunId.make("run:2")];
      yield* seedThread("a");
      yield* seedTool("a", 1, { runId: first });
      yield* seedStep("a", 2, 1, first);
      // Asked again without looking at the page again.
      yield* seedStep("a", 3, 1, first);
      yield* seedTool("a", 4, { runId: first });
      yield* seedStep("a", 5, 2, first);
      yield* seedTool("a", 6, { runId: second });
      yield* seedStep("a", 7, 3, second);
      const newest = (limit: number) =>
        listAskedQuestions({ threadId: ThreadId.make("a"), limit }).pipe(Effect.map(pictures));

      const whole = [
        ["request:a:7", "shot:a:6"],
        ["request:a:5", "shot:a:4"],
        ["request:a:3", null],
        ["request:a:2", "shot:a:1"],
      ];
      assert.deepEqual(yield* newest(4), whole);
      // Cut off: the step before the oldest listed one is unknown, so its picture could be that one's.
      assert.deepEqual(yield* newest(2), [whole[0], ["request:a:5", null]]);
      assert.deepEqual(yield* newest(3), [whole[0], whole[1], ["request:a:3", null]]);
    }).pipe(Effect.provide(layerStore)),
  );

  it.effect("reads turn items through the thread, type and status index only", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedThread("a");
      yield* seedQuestion("a", 1, [question("one", "First?")], { status: "pending" });
      yield* seedStep("a", 3, 1, RunId.make("run:1"));
      const statements: Array<string> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (endTime, exit) => {
            end(endTime, exit);
            const query = span.attributes.get("db.query.text");
            if (typeof query === "string") statements.push(query);
          };
          return span;
        },
      });
      yield* listAskedQuestions({}).pipe(Effect.withTracer(tracer));
      yield* listAskedQuestions({ threadId: ThreadId.make("a"), contains: "smoke-" }).pipe(
        Effect.withTracer(tracer),
      );
      yield* listAskedQuestions({ threadId: ThreadId.make("a") }).pipe(Effect.withTracer(tracer));
      // Only one session's whole list looks for pictures, once for all its steps.
      assert.lengthOf(statements, 4);
      const search = statements.splice(3)[0]!;
      const searchPlan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${search}`,
      )).map((row) => row.detail);
      assert.include(
        searchPlan,
        "SEARCH shot USING INDEX orchestration_v2_projection_turn_items_run_ordinal_idx (run_id=? AND ordinal>? AND ordinal<?)",
      );
      for (const statement of statements) {
        const plan = (yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${statement}`,
        )).map((row) => row.detail);
        const items = plan.filter((detail) => /\bitem\b/.test(detail));
        assert.isNotEmpty(items);
        for (const detail of items) {
          assert.include(
            detail,
            "SEARCH item USING INDEX orchestration_v2_projection_turn_items_thread_type_idx (thread_id=? AND type=?)",
          );
        }
      }
    }).pipe(Effect.provide(layerStore)),
  );

  it.effect("answers only a client that may read sessions", () =>
    Effect.gen(function* () {
      yield* seedThread("a");
      yield* seedQuestion("a", 1, [question("one", "First?")], { status: "pending" });
      const group = HarnessQuestionsRpcs.middleware(RpcScopeAuthorization);
      const clientWith = (
        scopes: ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthSettingsWriteScope>,
      ) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(harnessQuestionsRpcHandlers, RpcAuthorization.layer([...scopes])),
          ),
        );
      const reader = yield* clientWith([AuthOrchestrationReadScope]);
      assert.lengthOf((yield* reader[M.list]({})).rows, 1);
      const other = yield* clientWith([AuthSettingsWriteScope]);
      const refused = yield* other[M.list]({}).pipe(Effect.flip);
      assert.equal(refused._tag, "EnvironmentAuthorizationError");
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );
});
