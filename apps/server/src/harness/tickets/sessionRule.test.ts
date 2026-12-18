import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  IssueTrackerKind,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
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
import * as SessionRule from "./sessionRule.ts";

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
      SessionRule.sessionTicketCode({ ticketCode: " invr-595 ", senderCode: null }),
      "INVR-595",
    );
  });

  it("refuses a code carrying a path", () => {
    const result = SessionRule.sessionTicketCode({
      ticketCode: "INVR-1/../../projects",
      senderCode: "INVR-595",
    });
    assert.strictEqual(
      (result as SessionRule.HarnessSessionRuleError).reason,
      "ticket_code_invalid",
    );
  });

  it("inherits the sender's code", () => {
    assert.strictEqual(
      SessionRule.sessionTicketCode({ ticketCode: undefined, senderCode: "INVR-595" }),
      "INVR-595",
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
      worktreePath: null,
      createdBy: extra.senderThreadId === undefined ? "user" : "agent",
      creationSource: "web",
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

describe("thread.create under the Harness session rule", () => {
  it.effect("refuses a thread without a task code", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(create("thread:free"));
      assert.strictEqual(refusalReason(exit), "ticket_code_required");
    }).pipe(Effect.provide(layerWith("session-rule-free", true))),
  );

  it.effect("accepts a valid code and links the thread to its Invoyer task", () =>
    Effect.gen(function* () {
      yield* create("thread:coded", { ticketCode: " invr-595 " });
      const issues = yield* issuesOf("thread:coded");
      assert.deepStrictEqual(
        issues.map((link) => [link.tracker, link.host, link.key]),
        [[IssueTrackerKind.make("invoyer"), "invoyer.cloud", "INVR-595"]],
      );
      assert.strictEqual(SessionRule.ticketCodeOf({ issues }), "INVR-595");
    }).pipe(Effect.provide(layerWith("session-rule-coded", true))),
  );

  it.effect("gives an agent's thread its sender's code", () =>
    Effect.gen(function* () {
      yield* create("thread:sender", { ticketCode: "INVR-595" });
      yield* create("thread:worker", { senderThreadId: ThreadId.make("thread:sender") });
      assert.strictEqual(
        SessionRule.ticketCodeOf({ issues: yield* issuesOf("thread:worker") }),
        "INVR-595",
      );
    }).pipe(Effect.provide(layerWith("session-rule-sender", true))),
  );

  it.effect("refuses a malformed code", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(create("thread:bad", { ticketCode: "INVR-1/../x" }));
      assert.strictEqual(refusalReason(exit), "ticket_code_invalid");
    }).pipe(Effect.provide(layerWith("session-rule-bad", true))),
  );

  it.effect("refuses another provider even with a code", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        create("thread:codex", { ticketCode: "INVR-595", instanceId: codex }),
      );
      assert.strictEqual(refusalReason(exit), "provider_not_allowed");
    }).pipe(Effect.provide(layerWith("session-rule-codex", true))),
  );

  it.effect("refuses unlinking a session's last task code", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* create("thread:unlink", { ticketCode: "INVR-595" });
      const exit = yield* Effect.exit(
        orchestrator.dispatch({
          type: "thread.issue.unlink",
          commandId: CommandId.make("unlink:thread:unlink"),
          threadId: ThreadId.make("thread:unlink"),
          tracker: IssueTrackerKind.make("invoyer"),
          host: "invoyer.cloud",
          scope: "today",
          key: "INVR-595",
        }),
      );
      assert.strictEqual(refusalReason(exit), "ticket_code_required");
      assert.lengthOf(yield* issuesOf("thread:unlink"), 1);
    }).pipe(Effect.provide(layerWith("session-rule-unlink", true))),
  );

  it.effect("leaves T3 unchanged when the rule is not provided", () =>
    Effect.gen(function* () {
      yield* create("thread:t3", { instanceId: codex });
      assert.lengthOf(yield* issuesOf("thread:t3"), 0);
    }).pipe(Effect.provide(layerWith("session-rule-off", false))),
  );
});
