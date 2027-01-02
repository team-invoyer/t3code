import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { HARNESS_TOOLS_WS_METHODS as M, HarnessToolsRpcs } from "@t3tools/contracts/harnessTools";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { HarnessCards } from "../mcp/HarnessCards.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { HarnessRuns } from "../runs/HarnessRuns.ts";
import { NightQueue } from "../scheduled/NightQueue.ts";
import { SealedTasks } from "../scheduled/SealedTasks.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import { harnessToolsRpcHandlers } from "./rpcHandlers.ts";

const ticket = (code: string, projectId: number | null) => ({
  code,
  title: "Day work",
  stage: 6,
  stageLabel: null,
  blockedReason: null,
  project: projectId === null ? null : { id: projectId, name: "Project" },
});

describe("harnessSessions.continue", () => {
  it.effect(
    "reopens an open coordinator without asking Invoyer; starts one only with a folder",
    () => {
      const recorded = recordingEngine();
      const reads: Array<string> = [];
      let why: string | null = null;
      let coordinators: Array<{ code: string; threadId: string; state: "idle" }> = [
        { code: "JKLM-7", threadId: "thread-open", state: "idle" },
      ];
      const handlers = harnessToolsRpcHandlers({
        sessionId: "owner",
        scopes: [AuthAccessWriteScope],
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HarnessEngine, {
              ...recorded.engine,
              ticketCoordinators: () => Effect.sync(() => coordinators),
              whyNoStart: () => Effect.sync(() => why),
            }),
            Layer.succeed(TicketService, {
              get: (code: string) =>
                Effect.sync(() => {
                  reads.push(code);
                  return ticket(code, code === "JKLM-9" ? null : 10) as never;
                }),
            } as never),
            Layer.succeed(ProjectFolders, {
              folderFor: (id: number) => Effect.succeed(id === 10 ? "/work/jklm" : null),
            } as never),
            Layer.succeed(NightQueue, {} as never),
            Layer.succeed(UnitBoard, {} as never),
            Layer.succeed(SealedTasks, {} as never),
            Layer.succeed(ScheduledTaskService, {} as never),
            Layer.succeed(HarnessCards, {
              list: Effect.succeed(
                ["thread-open", "thread-gone"].map((threadId) => ({
                  id: `card:${threadId}`,
                  ticketCode: "JKLM-7",
                  threadId,
                  createdAt: "2026-12-29T10:00:00Z",
                  proposal: { kind: "clientDraft", label: "Status", text: "It is live." },
                })),
              ),
            } as never),
            Layer.succeed(ThreadManagementService, {
              getThreadShell: (id: string) =>
                Effect.succeed(id === "thread-open" ? { title: "JKLM-7 The menu" } : null),
            } as never),
            Layer.succeed(HarnessRuns, {} as never),
          ),
        ),
      );
      return Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(HarnessToolsRpcs);
        // The check before the engine's lock answers an open coordinator by itself.
        assert.deepStrictEqual(yield* client[M.sessionContinue]({ code: "jklm-7" }), {
          threadId: "thread-open",
          reopened: true,
        });
        assert.deepStrictEqual(reads, []);
        assert.deepStrictEqual(recorded.sessions, []);

        // A client draft names its chat, while that one is there.
        assert.deepStrictEqual(
          (yield* client[M.draftsList]({})).map(({ chat, threadId }) => [threadId, chat]),
          [
            ["thread-open", "JKLM-7 The menu"],
            ["thread-gone", undefined],
          ],
        );

        // A project without a folder starts nothing.
        const refused = yield* client[M.sessionContinue]({ code: "JKLM-9" }).pipe(Effect.flip);
        assert.strictEqual(refused.reason, "invalid");
        assert.include(refused.detail, "no folder");
        assert.deepStrictEqual(recorded.sessions, []);

        // The computer can't run a chat: its row says so, and Start starts nothing.
        coordinators = [];
        why = "This computer has none of your Claude rules.";
        const shown = yield* client[M.sessionPreview]({ code: "JKLM-7" });
        assert.deepInclude(shown, { folder: "/work/jklm", cannotStart: why });
        const barred = yield* client[M.sessionContinue]({ code: "JKLM-7" }).pipe(Effect.flip);
        assert.strictEqual(barred.detail, why);
        assert.deepStrictEqual(recorded.sessions, []);
        why = null;
        assert.isFalse("cannotStart" in (yield* client[M.sessionPreview]({ code: "JKLM-7" })));

        // Otherwise the engine starts it, in the ticket's folder.
        const started = yield* client[M.sessionContinue]({ code: "JKLM-7" });
        assert.deepStrictEqual(started, { threadId: "session-JKLM-7", reopened: false });
        assert.deepStrictEqual(recorded.sessions, [
          { code: "JKLM-7", title: "JKLM-7 Day work", folder: "/work/jklm", unattended: false },
        ]);
      }).pipe(Effect.provide(handlers));
    },
  );
});
