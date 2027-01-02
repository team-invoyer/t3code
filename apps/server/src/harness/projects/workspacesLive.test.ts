import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { pullRequestWatchTaskId } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectWorkspaces } from "./ProjectWorkspaces.ts";
import { layer } from "./workspacesLive.ts";

const PROJECT = ProjectId.make("project-1");
const idle = { activeRunId: null, activityRunStatus: null, status: "completed" } as const;
const task = (taskId: string) => ({ pendingBackgroundTasks: [{ taskId, kind: "command" }] });

/** The chats of `/shop`, each with a Claude process of its own but for `closed`. */
const shop = (chats: Readonly<Record<string, object>>) => {
  const ended: Array<string> = [];
  /** What happens to a chat right before its process would end. */
  const late = new Map<string, object>();
  const shells = new Map(
    Object.entries(chats).map(([id, over]) => [
      id,
      { ...liveThreadShell(ThreadId.make(id)), ...idle, ...over },
    ]),
  );
  const services = Layer.mergeAll(
    Layer.succeed(ProjectService, {
      getByWorkspaceRoot: (folder: string) =>
        Effect.succeed(folder === "/shop" ? Option.some({ id: PROJECT }) : Option.none()),
    } as never),
    Layer.succeed(ThreadManagementService, {
      getShellSnapshot: (options: object) =>
        Effect.sync(() => {
          // Neither archived nor settled chats are left out: they can still have a process.
          assert.deepStrictEqual(options, { projectId: PROJECT });
          return { threads: [...shells.values()] };
        }),
      getThreadShell: (id: string) => Effect.sync(() => ({ ...shells.get(id), ...late.get(id) })),
    } as never),
    Layer.succeed(ProjectionStoreV2, {
      getLiveSessionCwds: () =>
        Effect.succeed(
          new Map(
            [...shells.keys(), "elsewhere"].flatMap((id) => (id === "closed" ? [] : [[id, []]])),
          ),
        ),
      getThreadRecords: (id: string) =>
        Effect.succeed({
          providerThreads: [{ providerSessionId: null }, { providerSessionId: `session ${id}` }],
        }),
    } as never),
    Layer.succeed(ProviderSessionManagerV2, {
      isLive: (id: string) => Effect.sync(() => !ended.includes(id)),
      releaseUnlessBusy: ({
        providerSessionId,
        keepIf,
      }: {
        readonly providerSessionId: string;
        readonly keepIf: Effect.Effect<boolean>;
      }) =>
        Effect.gen(function* () {
          if (yield* keepIf) return false;
          ended.push(providerSessionId);
          return true;
        }),
    } as never),
  );
  const end = (folder = "/shop") =>
    ProjectWorkspaces.pipe(
      Effect.flatMap((workspaces) => workspaces.endIdleChats(folder)),
      Effect.provide(layer.pipe(Layer.provide(services))),
    );
  return { ended, late, end };
};

describe("ending a project's idle chats", () => {
  it.effect("ends the process of each, sub-sessions included, and of no other project's", () =>
    Effect.gen(function* () {
      const { end, ended } = shop({
        ticket: {},
        unit: { lineage: { parentThreadId: "ticket", relationshipToParent: "subagent" } },
        closed: {},
        // T3 itself watches that; no process of the chat does.
        watching: task(
          pullRequestWatchTaskId({ host: "github.com", repository: "team/shop", number: 7 }),
        ),
      });
      assert.isTrue(yield* end("/other"));
      assert.deepStrictEqual(ended, []);
      assert.isTrue(yield* end());
      assert.sameMembers(ended, ["session ticket", "session unit", "session watching"]);
    }),
  );

  it.effect("ends none while one of them is at work", () =>
    Effect.gen(function* () {
      const working = {
        "a turn runs": { status: "running", activeRunId: "run-1", activityRunStatus: "running" },
        "a turn waits its turn": { status: "queued" },
        "it asks the owner": { pendingRuntimeRequest: { requestId: "request-1" } },
        "a job of it is open": task("job-1"),
      };
      for (const [why, over] of Object.entries(working)) {
        const { end, ended } = shop({ ticket: {}, unit: over });
        assert.isFalse(yield* end(), why);
        assert.deepStrictEqual(ended, [], why);
      }
    }),
  );

  it.effect("says so when one begins to work meanwhile", () =>
    Effect.gen(function* () {
      const { end, ended, late } = shop({ ticket: {}, unit: {} });
      late.set("unit", { activityRunStatus: "starting" });
      assert.isFalse(yield* end());
      assert.notInclude(ended, "session unit");
    }),
  );
});
