import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  CommandId,
  MessageId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { OrchestrationV2CreationSource } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ThreadLaunchError } from "../../orchestration-v2/ThreadLaunchService.ts";
import * as SessionRule from "./sessionRule.ts";
import { clientCreationSource, refusesNonOwnerAnswer } from "./ownerConfirmation.ts";

describe("launchErrorMessage", () => {
  it("shows the Resolver refusal through the launch error chain, else the generic text", () => {
    for (const reason of SessionRule.HarnessSessionRuleReason.literals) {
      const refusal = new SessionRule.HarnessSessionRuleError({ reason });
      const launch = new ThreadLaunchError({
        operation: "create-thread",
        commandId: CommandId.make("c"),
        projectId: ProjectId.make("p"),
        cause: new Orchestrator.OrchestratorCommandRejectedError({
          commandId: CommandId.make("c"),
          commandType: "thread.create",
          cause: refusal,
        }),
      });
      assert.strictEqual(SessionRule.launchErrorMessage(launch), refusal.message);
    }
    assert.strictEqual(
      SessionRule.launchErrorMessage(
        new SessionRule.HarnessSessionRuleError({ reason: "ticket_code_required" }),
      ),
      "A Resolver session needs an Invoyer task code.",
    );
    assert.strictEqual(
      SessionRule.launchErrorMessage(new Error("disk full")),
      "Failed to launch thread",
    );
  });
});

describe("inheritTicketLink", () => {
  const code = (key: string) =>
    SessionRule.invoyerIssueLink({
      code: key,
      projectId: ProjectId.make("project:inherit"),
      createdBy: "user",
      linkedAt: "2026-12-19T00:00:00.000Z",
    });

  it("gives a delegated child its parent's code", () => {
    const child = SessionRule.inheritTicketLink(
      { issues: undefined },
      { issues: [code("JKLM-595")] },
    );
    assert.strictEqual(SessionRule.sessionCodeOf(child), "JKLM-595");
  });

  it("keeps a child's own code", () => {
    const child = SessionRule.inheritTicketLink(
      { issues: [code("JKLM-600")] },
      { issues: [code("JKLM-595")] },
    );
    assert.deepStrictEqual(
      child.issues?.map((link) => link.key),
      ["JKLM-600"],
    );
  });
});

describe("sessionTicketCode", () => {
  it("refuses a session without a code", () => {
    const result = SessionRule.sessionTicketCode({ ticketCode: undefined, senderCode: null });
    assert.instanceOf(result, SessionRule.HarnessSessionRuleError);
    assert.strictEqual(
      (result as SessionRule.HarnessSessionRuleError).reason,
      "ticket_code_required",
    );
  });

  it("normalizes a typed code like normalizeTaskCode", () => {
    assert.strictEqual(
      SessionRule.sessionTicketCode({ ticketCode: " jklm-595 ", senderCode: null }),
      "JKLM-595",
    );
  });

  it("refuses a code carrying a path", () => {
    const result = SessionRule.sessionTicketCode({
      ticketCode: "JKLM-1/../../projects",
      senderCode: "JKLM-595",
    });
    assert.strictEqual(
      (result as SessionRule.HarnessSessionRuleError).reason,
      "ticket_code_invalid",
    );
  });

  it("inherits the sender's code", () => {
    assert.strictEqual(
      SessionRule.sessionTicketCode({ ticketCode: undefined, senderCode: "JKLM-595" }),
      "JKLM-595",
    );
  });
});

const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");
const adapterFor = (instanceId: ProviderInstanceId) =>
  ({
    instanceId,
    driver: ProviderDriverKind.make(instanceId),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("No provider process needed"),
  }) as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = (name: string) =>
  ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([adapterFor(claude), adapterFor(codex)]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
const layerWith = (name: string, rule: boolean) =>
  Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
    rule ? layerOrchestrator(name).pipe(Layer.provide(SessionRule.layer)) : layerOrchestrator(name),
  );

const projectId = ProjectId.make("project:session-rule");
const create = (
  threadId: string,
  extra: {
    readonly ticketCode?: string;
    readonly instanceId?: ProviderInstanceId;
    readonly senderThreadId?: ThreadId;
    readonly worktreePath?: string;
    readonly creationSource?: OrchestrationV2CreationSource;
  } = {},
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId: ThreadId.make(threadId),
      projectId,
      title: threadId,
      modelSelection: { instanceId: extra.instanceId ?? claude, model: "claude-sonnet-5-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: extra.worktreePath ?? null,
      createdBy: extra.senderThreadId === undefined ? "user" : "agent",
      creationSource: extra.creationSource ?? "web",
      ...(extra.ticketCode === undefined ? {} : { ticketCode: extra.ticketCode }),
      ...(extra.senderThreadId === undefined
        ? {}
        : {
            initialMessage: {
              messageId: MessageId.make(`message:${threadId}`),
              text: "go",
              attachments: [],
              senderThreadId: extra.senderThreadId,
            },
          }),
    });
  });

const refusalReason = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.isTrue(Exit.isFailure(exit));
  const error = Cause.squash((exit as Exit.Failure<A, E>).cause);
  assert.strictEqual((error as { _tag: string })._tag, "OrchestratorCommandRejectedError");
  return (error as { cause: SessionRule.HarnessSessionRuleError }).cause.reason;
};

const issuesOf = (threadId: string) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    return (yield* store.getThread(ThreadId.make(threadId))).issues ?? [];
  });

describe("thread.create under the Resolver session rule", () => {
  it.effect("refuses a thread without a task code", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(create("thread:free"));
      assert.strictEqual(refusalReason(exit), "ticket_code_required");
    }).pipe(Effect.provide(layerWith("session-rule-free", true))),
  );

  it.effect("accepts a valid code and links the thread to its Invoyer task", () =>
    Effect.gen(function* () {
      yield* create("thread:coded", { ticketCode: " jklm-595 " });
      const issues = yield* issuesOf("thread:coded");
      assert.deepStrictEqual(
        issues.map((link) => [link.tracker, link.host, link.key]),
        [[IssueTrackerKind.make("invoyer"), "invoyer.cloud", "JKLM-595"]],
      );
      assert.strictEqual(SessionRule.sessionCodeOf({ issues }), "JKLM-595");
    }).pipe(Effect.provide(layerWith("session-rule-coded", true))),
  );

  it.effect("gives an agent's thread its sender's code", () =>
    Effect.gen(function* () {
      yield* create("thread:sender", { ticketCode: "JKLM-595" });
      yield* create("thread:worker", { senderThreadId: ThreadId.make("thread:sender") });
      assert.strictEqual(
        SessionRule.sessionCodeOf({ issues: yield* issuesOf("thread:worker") }),
        "JKLM-595",
      );
    }).pipe(Effect.provide(layerWith("session-rule-sender", true))),
  );

  it.effect("refuses a malformed code", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(create("thread:bad", { ticketCode: "JKLM-1/../x" }));
      assert.strictEqual(refusalReason(exit), "ticket_code_invalid");
    }).pipe(Effect.provide(layerWith("session-rule-bad", true))),
  );

  it.effect("refuses another provider even with a code", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        create("thread:codex", { ticketCode: "JKLM-595", instanceId: codex }),
      );
      assert.strictEqual(refusalReason(exit), "provider_not_allowed");
    }).pipe(Effect.provide(layerWith("session-rule-codex", true))),
  );

  // The owner's OpenAI account reviews pull requests for security, and nothing else may use it.
  it.effect("runs no chat, sub-session or scheduled task on the OpenAI account", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* create("thread:lead", { ticketCode: "JKLM-595" });
      const lead = ThreadId.make("thread:lead");
      for (const instanceId of [codex, ProviderInstanceId.make("openai-security")]) {
        const change = (type: "thread.model-selection.set" | "provider.switch") =>
          orchestrator.dispatch({
            type,
            commandId: CommandId.make(`${type}:${instanceId}`),
            threadId: lead,
            modelSelection: { instanceId, model: "gpt-6" },
          });
        const ways = {
          chat: create(`thread:chat:${instanceId}`, { ticketCode: "JKLM-595", instanceId }),
          subSession: create(`thread:sub:${instanceId}`, { senderThreadId: lead, instanceId }),
          scheduledTask: create(`thread:scheduled:${instanceId}`, {
            ticketCode: "JKLM-595",
            instanceId,
            creationSource: "server",
          }),
          pickedLater: change("thread.model-selection.set"),
          switched: change("provider.switch"),
        };
        for (const [way, attempt] of Object.entries(ways)) {
          assert.strictEqual(
            refusalReason(yield* Effect.exit(attempt)),
            "provider_not_allowed",
            way,
          );
        }
      }
      assert.strictEqual((yield* store.getThread(lead)).modelSelection.instanceId, claude);
    }).pipe(Effect.provide(layerWith("session-rule-openai", true))),
  );

  it.effect("refuses unlinking a session's last task code", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* create("thread:unlink", { ticketCode: "JKLM-595" });
      const exit = yield* Effect.exit(
        orchestrator.dispatch({
          type: "thread.issue.unlink",
          commandId: CommandId.make("unlink:thread:unlink"),
          threadId: ThreadId.make("thread:unlink"),
          tracker: IssueTrackerKind.make("invoyer"),
          host: "invoyer.cloud",
          scope: "today",
          key: "JKLM-595",
          createdBy: "user",
        }),
      );
      assert.strictEqual(refusalReason(exit), "ticket_code_required");
      assert.lengthOf(yield* issuesOf("thread:unlink"), 1);
    }).pipe(Effect.provide(layerWith("session-rule-unlink", true))),
  );

  it.effect("lets only the owner link or unlink an Invoyer task code", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* create("thread:repoint", { ticketCode: "JKLM-595" });
      const link = (key: string, createdBy: "user" | "agent", tracker = "invoyer") =>
        orchestrator.dispatch({
          type: "thread.issue.link",
          commandId: CommandId.make(`link:${key}:${createdBy}:${tracker}`),
          threadId: ThreadId.make("thread:repoint"),
          tracker: IssueTrackerKind.make(tracker),
          host: tracker === "invoyer" ? "invoyer.cloud" : "github.com",
          scope: tracker === "invoyer" ? "today" : "acme/app",
          key,
          projectId,
          url: "https://invoyer.cloud/",
          displayKey: key,
          title: key,
          source: createdBy === "user" ? "manual" : "agent",
          createdBy,
        });
      const unlink = (key: string, createdBy: "user" | "agent") =>
        orchestrator.dispatch({
          type: "thread.issue.unlink",
          commandId: CommandId.make(`unlink:${key}:${createdBy}`),
          threadId: ThreadId.make("thread:repoint"),
          tracker: IssueTrackerKind.make("invoyer"),
          host: "invoyer.cloud",
          scope: "today",
          key,
          createdBy,
        });

      assert.strictEqual(
        refusalReason(yield* Effect.exit(link("JKLM-600", "agent"))),
        "owner_only",
      );
      yield* link("JKLM-600", "user");
      assert.strictEqual(
        refusalReason(yield* Effect.exit(unlink("JKLM-595", "agent"))),
        "owner_only",
      );
      yield* link("7", "agent", "github");
      assert.deepStrictEqual(
        (yield* issuesOf("thread:repoint")).map((issue) => issue.key),
        ["JKLM-595", "JKLM-600", "7"],
      );
      yield* unlink("JKLM-595", "user");
      assert.strictEqual(
        SessionRule.sessionCodeOf({ issues: yield* issuesOf("thread:repoint") }),
        "JKLM-600",
      );
    }).pipe(Effect.provide(layerWith("session-rule-repoint", true))),
  );

  it.effect("lets only the owner answer a pending question", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* create("thread:answer", { ticketCode: "JKLM-595" });
      const respond = (createdBy: "user" | "agent" | undefined) =>
        Effect.exit(
          orchestrator.dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make(`respond:${String(createdBy)}`),
            threadId: ThreadId.make("thread:answer"),
            requestId: RuntimeRequestId.make("request:smoke-pass"),
            answers: { q: "Yes, PASS" },
            ...(createdBy === undefined ? {} : { createdBy, creationSource: "mcp" as const }),
          }),
        );

      assert.strictEqual(refusalReason(yield* respond("agent")), "owner_only");
      assert.strictEqual(refusalReason(yield* respond(undefined)), "owner_only");
      // The owner's answer passes the rule; this request does not exist, so dispatch says so.
      const owner = yield* respond("user");
      assert.isTrue(Exit.isFailure(owner));
      const error = Cause.squash((owner as Exit.Failure<unknown, unknown>).cause);
      assert.strictEqual((error as { _tag: string })._tag, "OrchestratorDispatchError");
      assert.include(String((error as { cause: unknown }).cause), "is no longer open");
    }).pipe(Effect.provide(layerWith("session-rule-answer", true))),
  );

  it.effect("gives a fork its source's task code", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* create("thread:fork-source", { ticketCode: "JKLM-595", worktreePath: "/tmp/wt" });
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork:side"),
        sourceThreadId: ThreadId.make("thread:fork-source"),
        targetThreadId: ThreadId.make("thread:fork-target"),
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.strictEqual(
        SessionRule.sessionCodeOf({ issues: yield* issuesOf("thread:fork-target") }),
        "JKLM-595",
      );
    }).pipe(Effect.provide(layerWith("session-rule-fork", true))),
  );

  it.effect("leaves T3 unchanged when the rule is not provided", () =>
    Effect.gen(function* () {
      yield* create("thread:t3", { instanceId: codex });
      assert.lengthOf(yield* issuesOf("thread:t3"), 0);
    }).pipe(Effect.provide(layerWith("session-rule-off", false))),
  );
});

describe("refusesNonOwnerAnswer", () => {
  it("refuses an answer from a connection without access:write, only in Resolver", () => {
    const answer = "runtime-request.respond";
    assert.isTrue(
      refusesNonOwnerAnswer({
        harness: true,
        scopes: [AuthOrchestrationReadScope],
        commandType: answer,
      }),
    );
    assert.isFalse(
      refusesNonOwnerAnswer({ harness: true, scopes: [AuthAccessWriteScope], commandType: answer }),
    );
    assert.isFalse(
      refusesNonOwnerAnswer({
        harness: true,
        scopes: [AuthOrchestrationReadScope],
        commandType: "message.dispatch",
      }),
    );
    assert.isFalse(
      refusesNonOwnerAnswer({
        harness: false,
        scopes: [AuthOrchestrationReadScope],
        commandType: answer,
      }),
    );
  });
});

describe("clientCreationSource", () => {
  it("makes a non-owner connection's message the app's in Resolver only", () => {
    const reader = [AuthOrchestrationReadScope];
    assert.strictEqual(
      clientCreationSource({ harness: true, scopes: reader, requested: "mobile" }),
      "server",
    );
    assert.strictEqual(
      clientCreationSource({ harness: true, scopes: [AuthAccessWriteScope], requested: "mobile" }),
      "mobile",
    );
    assert.strictEqual(
      clientCreationSource({ harness: true, scopes: [AuthAccessWriteScope], requested: undefined }),
      "web",
    );
    assert.strictEqual(
      clientCreationSource({ harness: false, scopes: reader, requested: undefined }),
      "web",
    );
    assert.strictEqual(
      clientCreationSource({ harness: false, scopes: reader, requested: "mobile" }),
      "mobile",
    );
    assert.strictEqual(
      clientCreationSource({ harness: true, scopes: [], requested: "web" }),
      "server",
    );
  });
});
