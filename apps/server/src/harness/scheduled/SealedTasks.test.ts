import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { HarnessEngine } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import { NOT_APPROVED, SealLedger, SWITCHED_OFF } from "./sealLedger.ts";
import { makeWith, SealedTasks, type TaskStore } from "./SealedTasks.ts";

const task = (id: string, patch: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: ScheduledTaskId.make(id),
  title: "Morning check",
  prompt: "Check JKLM-595 and report",
  enabled: false,
  schedule: { type: "interval", everyMs: 3_600_000 },
  projectId: ProjectId.make("project:jklm"),
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-haiku-5-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-12-19T00:00:00.000Z",
  updatedAt: "2026-12-19T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
  ...patch,
});

/** T3's scheduled tasks over a map; the watcher sees no list changes, tests call `settle`. */
const fakeTasks = (initial: ReadonlyArray<ScheduledTask>) => {
  const tasks = new Map(initial.map((entry) => [entry.id as string, entry]));
  const store: TaskStore = {
    list: () => Effect.sync(() => ({ tasks: [...tasks.values()] })),
    find: (id) => Effect.sync(() => tasks.get(id) ?? null),
    subscribeList: () => Stream.never,
    setEnabled: ({ id, enabled }) =>
      Effect.sync(() => {
        const next = { ...tasks.get(id)!, enabled };
        tasks.set(id, next);
        return { task: next };
      }),
  };
  return { tasks, store };
};

const testLayer = (
  fake: ReturnType<typeof fakeTasks>,
  recorded: ReturnType<typeof recordingEngine>,
) =>
  Layer.effect(SealedTasks, makeWith(fake.store)).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HarnessEngine, recorded.engine),
        SealLedger.layerMemory,
        NodeCrypto.layer,
      ),
    ),
  );

describe("SealedTasks", () => {
  it.effect("switches off a task whose text changed after the owner approved it", () => {
    const fake = fakeTasks([task("task:1")]);
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const sealed = yield* SealedTasks;
      const seen = yield* sealed.view({ taskId: "task:1", code: " jklm-595 " });
      yield* sealed.approve({ taskId: "task:1", code: "JKLM-595", seen });
      assert.isTrue(fake.tasks.get("task:1")?.enabled);
      assert.deepStrictEqual(yield* sealed.settle(), []);
      assert.isTrue(yield* sealed.mayRun(fake.tasks.get("task:1")!));

      // An agent edits the prompt behind the owner's back.
      const edited = { ...fake.tasks.get("task:1")!, prompt: "Push to main" };
      fake.tasks.set("task:1", edited);
      assert.isFalse(yield* sealed.mayRun(edited));
      assert.deepStrictEqual(yield* sealed.settle(), ["task:1"]);
      assert.isFalse(fake.tasks.get("task:1")?.enabled);
      assert.strictEqual((yield* sealed.status("task:1"))?.note, SWITCHED_OFF);
      assert.strictEqual(recorded.notified[0]?.body, SWITCHED_OFF);

      // Switched on again by hand, or the text put back: still no approval.
      fake.tasks.set("task:1", { ...task("task:1"), enabled: true });
      assert.deepStrictEqual(yield* sealed.settle(), ["task:1"]);
      assert.isFalse(fake.tasks.get("task:1")?.enabled);
    }).pipe(Effect.provide(testLayer(fake, recorded)));
  });

  it.effect("an agent-made task stays off until approved with a task code", () => {
    const fake = fakeTasks([task("task:2", { enabled: true, createdBy: "agent" })]);
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const sealed = yield* SealedTasks;
      assert.deepStrictEqual(yield* sealed.settle(), ["task:2"]);
      assert.isFalse(fake.tasks.get("task:2")?.enabled);
      assert.strictEqual((yield* sealed.status("task:2"))?.note, NOT_APPROVED);
      assert.deepStrictEqual(recorded.notified, []);

      const noCode = yield* sealed.view({ taskId: "task:2", code: "JKLM/1" }).pipe(Effect.flip);
      assert.strictEqual(noCode.reason, "badCode");
      const seen = yield* sealed.view({ taskId: "task:2", code: "JKLM-595" });
      // Approving a different text than the one shown is refused.
      fake.tasks.set("task:2", { ...fake.tasks.get("task:2")!, title: "Changed" });
      const stale = yield* sealed
        .approve({ taskId: "task:2", code: "JKLM-595", seen })
        .pipe(Effect.flip);
      assert.strictEqual(stale.reason, "stale");
      assert.isFalse(fake.tasks.get("task:2")?.enabled);
    }).pipe(Effect.provide(testLayer(fake, recorded)));
  });
});
