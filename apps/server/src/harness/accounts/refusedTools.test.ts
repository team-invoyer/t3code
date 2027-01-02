// oxlint-disable effecttsgo/node-builtin-import -- lists the toolkits' folders, so that none is missing here.
import * as NodeFS from "node:fs";

import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LIVE_STEP_THREAD } from "@t3tools/contracts/harnessSessions";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import * as HarnessSessionRule from "../tickets/sessionRule.ts";
import { disallowedTools } from "./refusedTools.ts";

/** Every tool of the server, read from the folders, so that a new toolkit is looked at too. */
const TOOLKITS = new URL("../../mcp/toolkits/", import.meta.url);
const files = [
  ...NodeFS.readdirSync(TOOLKITS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => `./${name}/tools.ts`),
  "../../harness/ccd/tools.ts",
  "../../harness/mcp/tools.ts",
];
const modules = await Promise.all(
  files.map((file): Promise<object> => import(new URL(file, TOOLKITS).href)),
);
const tools: Readonly<Record<string, Tool.Any>> = Object.assign(
  {},
  ...modules
    .flatMap((module): ReadonlyArray<unknown> => Object.values(module))
    .flatMap((made) => (Predicate.hasProperty(made, "tools") ? [made.tools] : [])),
);

/** Fields of the tools that write by which they reach a chat or a scheduled task. */
const OWN_PROJECT_ONLY = [
  "delete_scheduled_task scheduledTaskId",
  "link_issue threadId",
  "link_pull_request threadId",
  "link_pull_requests threadId",
  "run_scheduled_task_now taskId",
  "schedule_task scheduledTaskId",
  "t3_pending_request threadId",
  "t3_queue threadId",
  "t3_thread_configure threadId",
  "t3_thread_force_stop threadId",
  "t3_thread_group threadId",
  "t3_thread_interrupt threadId",
  "t3_thread_organize threadId",
  "t3_thread_send threadId",
  "t3_thread_send_attachments threadId",
  "t3_thread_transfer targetThreadId",
  "t3_thread_transfer threadId",
  "t3_thread_update threadId",
  "t3_workflow_stop threadId",
  "unlink_issue threadId",
  "unlink_pull_request threadId",
  "unlink_pull_requests threadId",
  "unwatch_pull_request threadId",
  "watch_pull_request threadId",
];
const REACH_NOTHING_ELSEWHERE = [
  // A read, though it marks what the reader's own tasks reported.
  "t3_thread_read threadId",
  // A chat on the other computer, by the word of its server.
  "t3_thread_import source.threadId",
  "t3_thread_launch delegatedFrom.threadId",
  // Their handlers know the caller's family, its own suggestions and its own tasks only.
  "archive_session session",
  "archive_session session_id",
  "dismiss_task task_id",
  "send_message session_id",
  "task_cancel taskId",
  "task_status taskId",
  // The owner's press runs it.
  "t3_widget_set elements.action.scheduledTaskId",
  "t3_widget_set elements.items.action.scheduledTaskId",
  // No chat and no task by its id.
  "create_threads threads",
  "delegate_task task",
  "pull_request_respond reviewThreadId",
  "schedule_task bindToCurrentThread",
  "schedule_task freshSession",
  "t3_environment_preferences_update defaultThreadEnvMode",
  "t3_project_update defaultThreadEnvMode",
];
const READS_OF_ANY_CHAT = [
  "get_session session_id",
  "list_events session_id",
  "list_scheduled_tasks scheduledTaskId",
  "list_thread_issues threadId",
  "list_thread_pull_requests threadId",
  "t3_background_wait taskIds",
  "t3_thread_wait threadId",
  "t3_worktree_list threadId",
];

/** The path of every field in a tool's schema. */
const fieldsOf = (schema: unknown, at = ""): ReadonlyArray<string> => {
  if (Array.isArray(schema)) return schema.flatMap((one) => fieldsOf(one, at));
  if (!Predicate.isObject(schema)) return [];
  return Object.entries(schema).flatMap(([key, value]) =>
    key === "properties" && Predicate.isObject(value)
      ? Object.entries(value).flatMap(([name, inner]) => [
          `${at}${name}`,
          ...fieldsOf(inner, `${at}${name}.`),
        ])
      : /^(?:anyOf|oneOf|allOf|items|prefixItems|\$defs)$/.test(key)
        ? fieldsOf(key === "$defs" ? Object.values(value as object) : value, at)
        : [],
  );
};

const EVERY = disallowedTools({ mainSession: true, subSession: true, liveStep: true }).filter(
  (name) => name.startsWith("mcp__"),
);
const bare = (name: string) => name.split("__").at(-1)!;

const probe = {
  parameters: Schema.Record(Schema.String, Schema.Json),
  success: Schema.String,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
};
const names = [
  ...new Set([
    ...EVERY.map(bare),
    "t3_background_wait",
    "get_ticket",
    "t3_project_read",
    "t3_thread_read",
    "t3_thread_import",
    ...OWN_PROJECT_ONLY.map((field) => field.split(" ")[0]!),
  ]),
];
const Tools = Toolkit.make(
  ...names.map((name) =>
    Tool.make(name, probe).annotate(Tool.Readonly, name === "t3_project_read"),
  ),
);
const layerTools = McpToolAccess.HandlersLayer.layer(
  McpToolAccess.toLayer(
    Tools,
    Object.fromEntries(
      names.map((name) => [name, McpToolAccess.reads(() => Effect.succeed("ran"))]),
    ),
  ),
);

/** What a chat may read of another project too. */
const READS_OF_ANY_PROJECT = [
  "t3_project_read",
  "t3_thread_list",
  "t3_thread_search",
  "list_scheduled_tasks",
  "t3_mcp_servers_read",
  "list_issues",
  "read_issue",
];

const MAIN = "thread:main";
const UNIT = "thread:unit";
const LIVE = `${LIVE_STEP_THREAD}1`;
const threads = Layer.succeed(ThreadManagementService, {
  getThreadShell: (id: ThreadId) =>
    id === "thread:gone"
      ? Effect.succeed(null)
      : Effect.succeed({
          ...liveThreadShell(id),
          ...(id === "thread:foreign" ? { projectId: ProjectId.make("project:made") } : {}),
          ...(id === MAIN
            ? {}
            : {
                lineage: {
                  rootThreadId: ThreadId.make(MAIN),
                  parentThreadId: ThreadId.make(MAIN),
                  relationshipToParent: "subagent" as const,
                },
              }),
        }),
} as never);

const schedules = Layer.succeed(ScheduledTaskService, {
  find: (id: string) =>
    Effect.succeed(
      id === "thread:gone"
        ? null
        : { projectId: id === "thread:foreign" ? "project:made" : "project:mcp-test" },
    ),
} as never);

/** What `caller` gets when it calls `name` past every hook of the CLI: "ran", or the refusal. */
const call = (
  name: string,
  caller: string | null,
  params: Readonly<Record<string, Schema.Json>> = {},
) =>
  Effect.gen(function* () {
    const built = yield* Tools;
    const { result } = yield* built
      .handle(name, params)
      .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
    return typeof result === "string" ? result : (result as OrchestratorMcpFailure).message;
  }).pipe(
    Effect.provide(Layer.mergeAll(layerTools, threads, schedules)),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "test",
      thread:
        caller === null
          ? undefined
          : {
              threadId: ThreadId.make(caller),
              providerSessionId: "session",
              providerInstanceId: ProviderInstanceId.make("claude"),
            },
      client: undefined,
      capabilities: new Set(["orchestration"] as const),
      issuedAt: 0,
    }),
  );

describe("the tools a chat does not get", () => {
  it.effect("are refused by the server as the CLI is told not to offer them", () =>
    Effect.gen(function* () {
      const kinds = [
        [MAIN, { mainSession: true, subSession: false, liveStep: false }],
        [UNIT, { mainSession: false, subSession: true, liveStep: false }],
        [LIVE, { mainSession: false, subSession: true, liveStep: true }],
        [null, { mainSession: false, subSession: false, liveStep: false }],
      ] as const;
      for (const [caller, kind] of kinds) {
        const never = new Set(disallowedTools(kind).map(bare));
        for (const name of new Set(EVERY.map(bare)))
          assert.strictEqual(
            (yield* call(name, caller)) !== "ran",
            never.has(name),
            `${caller} ${name}`,
          );
        assert.strictEqual(yield* call("get_ticket", caller), "ran");
      }
    }).pipe(Effect.provide(HarnessSessionRule.layer)),
  );

  it.effect("say what to do instead, and an unread chat gets none of them", () =>
    Effect.gen(function* () {
      assert.include(yield* call("notify_user", UNIT), "does not ask the owner. Park it");
      const forOwner = { needsUserAction: true };
      assert.include(yield* call("t3_background_wait", UNIT, forOwner), "Park it");
      assert.strictEqual(yield* call("t3_background_wait", UNIT), "ran");
      assert.strictEqual(yield* call("t3_background_wait", MAIN, forOwner), "ran");
      for (const name of ["create", "update", "review", "respond"])
        assert.include(yield* call(`pull_request_${name}`, MAIN), "Use git and gh", name);
      for (const name of ["create_issue", "comment_on_issue", "set_issue_state"])
        for (const caller of [MAIN, UNIT, null])
          assert.include(yield* call(name, caller), "Use gh for an issue", name);
      assert.include(yield* call("preview_open", MAIN), "headless Playwright");
      assert.include(yield* call("notify_user", "thread:gone"), "could not read this chat");
    }).pipe(Effect.provide(HarnessSessionRule.layer)),
  );

  it.effect("no agent changes projects, whoever calls", () =>
    Effect.gen(function* () {
      for (const caller of [MAIN, UNIT, LIVE, null])
        for (const name of ["create", "update", "delete", "clone"])
          assert.strictEqual(
            yield* call(`t3_project_${name}`, caller, { title: "Shop" }),
            "Only the owner changes projects in Resolver.",
          );
      assert.strictEqual(yield* call("t3_project_read", UNIT, { projectId: "elsewhere" }), "ran");
      // Its command would run outside every sandbox, in other chats too.
      assert.strictEqual(
        yield* call("t3_mcp_server_update", MAIN, { name: "made", server: { command: "./made" } }),
        "Only the owner changes MCP servers in Resolver.",
      );
    }).pipe(Effect.provide(HarnessSessionRule.layer)),
  );

  it.effect("a chat starts work in its own project only", () =>
    Effect.gen(function* () {
      const own = { projectId: "project:mcp-test" };
      const foreign = { projectId: "project:made" };
      const REFUSED = "A chat in Resolver starts work in its own project only.";
      for (const caller of [MAIN, UNIT]) {
        for (const name of ["t3_thread_launch", "schedule_task"]) {
          assert.strictEqual(yield* call(name, caller, foreign), REFUSED, name);
          assert.strictEqual(yield* call(name, caller, own), "ran", name);
          assert.strictEqual(yield* call(name, caller), "ran", name);
        }
        assert.strictEqual(yield* call("t3_thread_launch", caller, { scratch: true }), REFUSED);
        for (const name of ["delegate_task", "create_threads"]) {
          const target = { environmentId: "there", ...foreign };
          const params = name === "delegate_task" ? { target } : { threads: [{}, { target }] };
          assert.strictEqual(yield* call(name, caller, params), REFUSED, name);
          assert.strictEqual(yield* call(name, caller, { target: own }), "ran", name);
        }
      }
      // Whoever is no chat has no project of its own, a chat of a linked computer included.
      assert.strictEqual(yield* call("t3_thread_launch", null, own), REFUSED);
      assert.include(yield* call("t3_thread_launch", "thread:gone", own), "could not read");
    }).pipe(Effect.provide(HarnessSessionRule.layer)),
  );

  it.effect("a chat acts on chats and scheduled tasks of its own project only", () =>
    Effect.gen(function* () {
      const REFUSED = "A chat in Resolver starts work in its own project only.";
      for (const [name = "", field = ""] of OWN_PROJECT_ONLY.map((one) => one.split(" "))) {
        for (const caller of [MAIN, UNIT]) {
          for (const id of ["thread:foreign", "thread:gone"])
            assert.strictEqual(yield* call(name, caller, { [field]: id }), REFUSED, name);
          // The coordinator, a sub-session and the chat itself are in its project.
          for (const id of [MAIN, UNIT])
            assert.strictEqual(yield* call(name, caller, { [field]: id }), "ran", name);
          const here = { [field]: MAIN, environmentId: "environment" };
          assert.strictEqual(yield* call(name, caller, here), "ran", name);
          const there = { [field]: MAIN, environmentId: "there" };
          assert.strictEqual(yield* call(name, caller, there), REFUSED, name);
          assert.strictEqual(yield* call(name, caller), "ran", name);
        }
        assert.strictEqual(yield* call(name, null, { [field]: MAIN }), REFUSED, name);
      }
      const both = { threadId: MAIN, targetThreadId: "thread:foreign" };
      assert.strictEqual(yield* call("t3_thread_transfer", MAIN, both), REFUSED);
      for (const caller of [MAIN, null]) {
        assert.strictEqual(
          yield* call("t3_thread_read", caller, { threadId: "thread:foreign" }),
          "ran",
        );
        assert.strictEqual(
          yield* call("t3_thread_import", caller, { projectId: "project:made" }),
          "ran",
        );
      }
    }).pipe(Effect.provide(HarnessSessionRule.layer)),
  );

  it.effect("T3 without Resolver refuses none of them", () =>
    Effect.gen(function* () {
      for (const name of names) assert.strictEqual(yield* call(name, UNIT), "ran");
    }),
  );

  it("are tools the server has, and each can say the refusal", () => {
    const refusal = new OrchestratorMcpFailure({ code: "capability_denied", message: "No." });
    // Of the others that take a project none may start or change something in a foreign one.
    const takes = Object.values(tools).filter(
      ({ parametersSchema }) =>
        Predicate.hasProperty(parametersSchema, "fields") &&
        Predicate.hasProperty(parametersSchema.fields, "projectId"),
    );
    assert.sameMembers(
      takes.flatMap((tool) => (Context.get(tool.annotations, Tool.Readonly) ? [tool.name] : [])),
      READS_OF_ANY_PROJECT,
    );
    // Whoever adds a field that may name a chat or a task decides here what it reaches.
    const naming = (isReadonly: boolean) =>
      Object.values(tools)
        .filter((tool) => Context.get(tool.annotations, Tool.Readonly) === isReadonly)
        .flatMap((tool) =>
          [...new Set(fieldsOf(Tool.getJsonSchema(tool)))]
            .filter((path) => /thread|session|chat|task/i.test(path.split(".").at(-1)!))
            .map((path) => `${tool.name} ${path}`),
        );
    assert.sameMembers(naming(false), [...OWN_PROJECT_ONLY, ...REACH_NOTHING_ELSEWHERE]);
    assert.sameMembers(naming(true), READS_OF_ANY_CHAT);
    for (const name of names) {
      assert.isDefined(tools[name], name);
      // oxlint-disable-next-line t3code/no-inline-schema-compile -- each tool has its own
      assert.isTrue(Schema.is(tools[name]!.failureSchema)(refusal), name);
    }
  });
});
