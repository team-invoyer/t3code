// oxlint-disable effecttsgo/node-builtin-import -- randomUUID only makes dispatch command ids unique; nothing replays or seeds them.
import * as NodeCrypto from "node:crypto";

import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { HarnessEngine, HarnessEngineError } from "./HarnessEngine.ts";

// HarnessEngine over T3's orchestration: the supervisor's messages, rollovers, stops and queued
// units become ordinary thread commands, sent as the server (never as the owner).

const failWith = (operation: string) => (cause: { readonly message: string }) =>
  new HarnessEngineError({ operation, detail: cause.message });

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService;
  const launches = yield* ThreadLaunchService;
  const sessions = yield* ProviderSessionManagerV2;
  const projects = yield* ProjectService;
  const settings = yield* ServerSettingsService;
  const folders = yield* ProjectFolders;

  const thread = (threadId: string, operation: string) =>
    threads.getThreadProjection(ThreadId.make(threadId)).pipe(Effect.mapError(failWith(operation)));

  const send = (threadId: string, text: string, label: string) => {
    const id = NodeCrypto.randomUUID();
    return orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`harness:${label}:${id}`),
        threadId: ThreadId.make(threadId),
        messageId: MessageId.make(`message:harness:${label}:${id}`),
        text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(Effect.asVoid, Effect.mapError(failWith(`send ${label}`)));
  };

  return HarnessEngine.of({
    sendMessage: Effect.fn("HarnessEngine.sendMessage")(function* (input) {
      yield* send(input.threadId, input.text, input.kind);
    }),

    reopenSession: Effect.fn("HarnessEngine.reopenSession")(function* (threadId) {
      const projection = yield* thread(threadId, "reopenSession");
      const active = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      );
      if (active?.providerSessionId == null) return;
      // Only while idle: the next turn opens a new query under the thread's new placement.
      yield* sessions
        .releaseUnlessBusy({
          providerSessionId: active.providerSessionId,
          ownProviderThreadIds: [],
          throughRunOrdinal: 0,
          reason: "manual_shutdown",
        })
        .pipe(Effect.asVoid, Effect.mapError(failWith("reopenSession")));
    }),

    startRolledThread: Effect.fn("HarnessEngine.startRolledThread")(function* (input) {
      const from = (yield* thread(input.fromThreadId, "startRolledThread")).thread;
      const code = ticketCodeOf(from);
      const launched = yield* launches
        .launch({
          commandId: CommandId.make(`harness:rollover:${NodeCrypto.randomUUID()}`),
          projectId: from.projectId,
          title: from.title,
          modelSelection: from.modelSelection,
          runtimeMode: from.runtimeMode,
          interactionMode: from.interactionMode,
          workspaceStrategy:
            from.worktreePath === null
              ? { type: "root", branch: from.branch ?? undefined }
              : {
                  type: "existing_worktree",
                  worktreePath: from.worktreePath,
                  branch: from.branch ?? undefined,
                },
          ...(code === null ? {} : { ticketCode: code }),
          initialMessage: { text: input.prompt, attachments: [], senderThreadId: from.id },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failWith("startRolledThread")));
      return launched.threadId as string;
    }),

    stopThread: Effect.fn("HarnessEngine.stopThread")(function* (threadId) {
      const { thread: current } = yield* thread(threadId, "stopThread");
      yield* threads
        .interruptThread({
          projectId: current.projectId,
          commandId: CommandId.make(`harness:stop:${NodeCrypto.randomUUID()}`),
          threadId: current.id,
          reason: "Harness rolled this session over.",
        })
        .pipe(Effect.asVoid, Effect.mapError(failWith("stopThread")));
    }),

    // A delegation needs its coordinator's live run, so the coordinator delegates it again.
    launchUnit: Effect.fn("HarnessEngine.launchUnit")(function* (unit) {
      yield* send(
        unit.coordinatorThreadId,
        `[Harness: unit board] The folder is free: unit "${unit.title}" of ${unit.ticket} may start now. Call delegate_task again with the same title and this prompt:\n\n${unit.brief}`,
        "unit",
      );
    }),

    startTicketSession: Effect.fn("HarnessEngine.startTicketSession")(function* (input) {
      const project = yield* projects
        .getByWorkspaceRoot(input.folder)
        .pipe(Effect.mapError(failWith("startTicketSession")));
      if (Option.isNone(project)) {
        return yield* new HarnessEngineError({
          operation: "startTicketSession",
          detail: `no project at ${input.folder}`,
        });
      }
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(failWith("startTicketSession")),
      );
      if (current.defaultModelSelection === null) {
        return yield* new HarnessEngineError({
          operation: "startTicketSession",
          detail: "no default model is set",
        });
      }
      const launched = yield* launches
        .launch({
          commandId: CommandId.make(`harness:ticket:${input.code}:${NodeCrypto.randomUUID()}`),
          projectId: project.value.id,
          title: input.title,
          modelSelection: current.defaultModelSelection,
          runtimeMode: current.defaultRuntimeMode,
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          ticketCode: input.code,
          initialMessage: { text: input.code, attachments: [] },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failWith("startTicketSession")));
      return launched.threadId as string;
    }),

    // shortcut: no Waiting-on-you surface yet, so an item goes to its thread or only to the
    // log; move it there once that screen exists.
    notifyOwner: Effect.fn("HarnessEngine.notifyOwner")(function* (item) {
      if (item.threadId === null) {
        yield* Effect.logWarning("Harness item for the owner", {
          topic: item.topic,
          title: item.title,
        });
        return;
      }
      yield* send(item.threadId, `[Harness: ${item.title}]\n\n${item.body}`, "notify");
    }),

    projectFolder: Effect.fn("HarnessEngine.projectFolder")(function* (id) {
      return yield* folders.folderFor(id).pipe(Effect.mapError(failWith("projectFolder")));
    }),
  });
});
