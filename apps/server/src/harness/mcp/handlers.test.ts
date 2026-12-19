import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as InvoyerApi from "@t3tools/issue-tracker-invoyer/server/InvoyerApi";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import * as TicketService from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { baseLayer, recordingEngine } from "../units/testEngine.testkit.ts";
import * as HarnessCards from "./HarnessCards.ts";
import * as HarnessHandlers from "./handlers.ts";
import { FIELD_CHARS, HarnessToolkit } from "./tools.ts";

const TOKEN = "inv_secret_token_value";
const OWN = ThreadId.make("thread-own");
const CHILD = ThreadId.make("thread-child");
const FREE = ThreadId.make("thread-free");

const TASK = {
  ticket_id: "INVR-595",
  title: "Harness on T3",
  internal_stage: 6,
  project: { id: 15, name: "invoyer admin" },
  scope: "S".repeat(FIELD_CHARS + 5),
  internal_description: "<h2>CURRENT STATE</h2><p>NEXT ACTION: merge U3</p>",
};

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

const shell = (
  id: ThreadId,
  options: { readonly code?: string; readonly parent?: ThreadId },
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(id),
  title: `Session ${id}`,
  lineage: {
    rootThreadId: options.parent ?? id,
    parentThreadId: options.parent ?? null,
    relationshipToParent: null,
  },
  issues:
    options.code === undefined
      ? []
      : [
          invoyerIssueLink({
            code: options.code,
            projectId: ProjectId.make("project:mcp-test"),
            createdBy: "user",
            linkedAt: "2026-12-19T00:00:00.000Z",
          }),
        ],
});

const SHELLS: Record<string, OrchestrationV2ThreadShell> = {
  [OWN]: shell(OWN, { code: "INVR-595" }),
  [CHILD]: shell(CHILD, { parent: OWN }),
  [FREE]: shell(FREE, {}),
};

const scopeFor = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("harness-environment"),
  requestNamespace: "harness-provider-session",
  thread: {
    threadId,
    providerSessionId: "harness-provider-session",
    providerInstanceId: liveThreadShell(threadId).providerInstanceId,
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
});

/** Invoyer answers reads with TASK (plus `held`) and PUTs with success; every request is kept. */
const putThenRead = (held: Record<string, unknown>) => (seen: Seen) =>
  seen.method === "PUT"
    ? Response.json({ success: true, data: {} })
    : seen.url.endsWith("/api/projects")
      ? Response.json({
          data: [
            { id: 15, name: "invoyer admin" },
            { id: 20, name: "BRC" },
          ],
        })
      : Response.json({ data: { ...TASK, ...held } });

const makeHarness = Effect.fn("makeHarnessToolkit")(function* (
  answer: (seen: Seen) => Response = putThenRead({}),
) {
  const requests: Array<Seen> = [];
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
      credentials: { get: () => Effect.succeedSome({ token: TOKEN, fields: {} }) },
    }),
  );
  const engine = recordingEngine();
  const threads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (threadId) => Effect.succeed(SHELLS[threadId] ?? null),
      }),
    ),
  ).pipe(Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "harness-mcp" })));
  const services = Layer.mergeAll(
    threads,
    Layer.effect(TicketService.TicketService, TicketService.make).pipe(
      Layer.provide(InvoyerApi.layer.pipe(Layer.provideMerge(Layer.merge(http, host)))),
    ),
    Layer.succeed(HarnessEngine, engine.engine),
    HarnessCards.layer.pipe(
      Layer.provideMerge(Layer.merge(baseLayer("t3-harness-mcp-"), NodeCrypto.layer)),
    ),
  );
  const context = yield* Layer.build(services);
  const toolkit = yield* HarnessToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(HarnessHandlers.layer)),
    Effect.provideContext(context),
  );
  const call = <Name extends keyof typeof HarnessToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    threadId: ThreadId = OWN,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown>),
      // A refusal comes back as the value the agent reads.
      Effect.catch((error) => Effect.succeed(error as unknown as Record<string, unknown>)),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(threadId)),
      Effect.provideContext(context),
    );
  const cards = yield* HarnessCards.HarnessCards.pipe(Effect.provideContext(context));
  return { call, requests, engine, cards };
});

const writes = (requests: ReadonlyArray<Seen>) => requests.filter((seen) => seen.method !== "GET");

describe("Harness MCP tools", () => {
  it.effect("get_ticket reads the caller's own task and cuts long fields", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const result = yield* call("get_ticket", {});
      const ticket = result.ticket as { code: string; scope: string };
      assert.strictEqual(ticket.code, "INVR-595");
      assert.strictEqual(ticket.scope.length, FIELD_CHARS);
      assert.deepStrictEqual(result.cut, ["scope"]);
      assert.isTrue(requests.every((seen) => seen.url.includes("/api/tasks/INVR-595")));

      const rest = yield* call("get_ticket", { field: "scope", offset: FIELD_CHARS });
      assert.deepStrictEqual(rest.field, {
        name: "scope",
        text: "SSSSS",
        offset: FIELD_CHARS,
        nextOffset: null,
      });
      assert.notInclude(JSON.stringify([result, rest]), TOKEN);
    }),
  );

  it.effect("a sub-session works under its parent's task; a session without one is refused", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const child = yield* call("get_ticket", {}, CHILD);
      assert.strictEqual((child.ticket as { code: string }).code, "INVR-595");

      const before = requests.length;
      const free = yield* call("get_ticket", {}, FREE);
      assert.strictEqual(free._tag, "OrchestratorMcpFailure");
      assert.strictEqual(requests.length, before);
    }),
  );

  it.effect("update_ticket writes the caller's task through TicketService", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness(
        putThenRead({ internal_stage: 13, internal_stage_blocked_reason: "3 parked questions" }),
      );
      const result = yield* call("update_ticket", {
        stage: 13,
        blockedReason: "3 parked questions",
      });
      assert.strictEqual(result.outcome, "confirmed");
      assert.deepStrictEqual(
        writes(requests).map((seen) => [seen.method, seen.url, seen.body]),
        [
          [
            "PUT",
            "https://invoyer.cloud/api/tasks/INVR-595",
            { internal_stage: 13, internal_stage_blocked_reason: "3 parked questions" },
          ],
        ],
      );
    }),
  );

  it.effect("update_ticket refuses stage 12 and an unreasoned 13 and writes nothing", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const twelve = yield* call("update_ticket", { stage: 12 });
      assert.strictEqual(twelve._tag, "TicketError");
      assert.strictEqual(twelve.reason, "invalid");
      const thirteen = yield* call("update_ticket", { stage: 13 });
      assert.strictEqual(thirteen._tag, "TicketError");
      assert.deepStrictEqual(writes(requests), []);
    }),
  );

  it.effect("notify_user raises one Waiting-on-you item as the session's words", () =>
    Effect.gen(function* () {
      const { call, engine } = yield* makeHarness();
      const result = yield* call("notify_user", {
        awaiting: "smoke-pass\nclick",
        message: "Step 3 needs you",
      });
      assert.deepStrictEqual(result, { notified: true });
      assert.deepStrictEqual(engine.notified, [
        {
          topic: `thread ${OWN}: smoke-pass click`,
          title: "INVR-595 · smoke-pass click",
          body: `From the session "Session ${OWN}": Step 3 needs you`,
          threadId: OWN,
        },
      ]);
      const bad = yield* call("notify_user", { awaiting: "x", ticketCode: "INVR-1/../x" });
      assert.strictEqual(bad._tag, "OrchestratorMcpFailure");
      assert.strictEqual(engine.notified.length, 1);
    }),
  );

  it.effect("propose_time_entry makes a card and books nothing", () =>
    Effect.gen(function* () {
      const { call, requests, cards } = yield* makeHarness();
      const result = yield* call("propose_time_entry", {
        hours: 1.234,
        description: "Built the agent tools.",
        chain: "expert 2.0h × 0.6 = 1.2",
      });
      assert.strictEqual(result.booked, false);
      const [card] = yield* cards.list;
      assert.strictEqual(card?.id, result.cardId);
      assert.strictEqual(card?.ticketCode, "INVR-595");
      assert.deepStrictEqual(card?.proposal, {
        kind: "timeEntry",
        hours: 1.23,
        description: "Built the agent tools.",
        chain: "expert 2.0h × 0.6 = 1.2",
        runningTotal: null,
      });
      const zero = yield* call("propose_time_entry", { hours: 0, description: "x" });
      assert.strictEqual(zero._tag, "OrchestratorMcpFailure");
      assert.deepStrictEqual(requests, []);
    }),
  );

  it.effect("draft_client_text never posts, and stops at 20 waiting drafts", () =>
    Effect.gen(function* () {
      const { call, requests, cards } = yield* makeHarness();
      const result = yield* call("draft_client_text", {
        ticketCode: " brc-12 ",
        text: "Sveiki, pataisyta.",
      });
      assert.strictEqual(result.posted, false);
      const [card] = yield* cards.list;
      assert.strictEqual(card?.ticketCode, "BRC-12");
      assert.deepStrictEqual(card?.proposal, {
        kind: "clientDraft",
        label: "client comment",
        text: "Sveiki, pataisyta.",
      });
      for (let index = 1; index < 20; index++) {
        yield* call("draft_client_text", { text: `draft ${index}` });
      }
      const full = yield* call("draft_client_text", { text: "one too many" });
      assert.strictEqual(full._tag, "OrchestratorMcpFailure");
      assert.strictEqual((yield* cards.list).length, 20);
      assert.deepStrictEqual(requests, []);
    }),
  );

  it.effect("propose_task takes the parent's project and creates nothing", () =>
    Effect.gen(function* () {
      const { call, requests } = yield* makeHarness();
      const own = yield* call("propose_task", { title: "Follow-up", description: "Do it." });
      assert.deepStrictEqual(own.project, { id: 15, name: "invoyer admin" });
      assert.strictEqual(own.created, false);

      const wrong = yield* call("propose_task", {
        title: "Sub",
        description: "Do it.",
        parentCode: "INVR-595",
        project: "BRC",
      });
      assert.strictEqual(wrong._tag, "OrchestratorMcpFailure");
      const unknown = yield* call("propose_task", {
        title: "Other",
        description: "Do it.",
        project: "Nope",
      });
      assert.strictEqual(unknown._tag, "OrchestratorMcpFailure");
      assert.deepStrictEqual(writes(requests), []);
    }),
  );
});
