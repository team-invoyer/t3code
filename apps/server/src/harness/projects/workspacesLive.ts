// oxlint-disable effecttsgo/node-builtin-import -- randomUUID only makes command ids unique; nothing replays or seeds them.
import * as NodeCrypto from "node:crypto";

import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isLiveSubagentShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectWorkspaces, ProjectWorkspacesError } from "./ProjectWorkspaces.ts";

// ProjectWorkspaces over T3: a linked folder is the T3 project rooted there; its running
// sessions are the project's unsettled threads.

const failWith = (operation: string) => (cause: { readonly message: string }) =>
  new ProjectWorkspacesError({ operation, detail: cause.message });

/** A turn of it runs, or waits to, or a background job of it is open. T3 watches pull requests itself. */
const isAtWork = (chat: OrchestrationV2ThreadShell): boolean =>
  isLiveSubagentShell({
    ...chat,
    pendingBackgroundTasks: (chat.pendingBackgroundTasks ?? []).filter(
      (task) => !isPullRequestWatchTask(task),
    ),
  });

const make = Effect.gen(function* () {
  const projects = yield* ProjectService;
  const threads = yield* ThreadManagementService;
  const projections = yield* ProjectionStoreV2;
  const sessions = yield* ProviderSessionManagerV2;

  const running = Effect.fn("ProjectWorkspaces.running")(
    function* (folder: string, _operation: string) {
      const project = yield* projects.getByWorkspaceRoot(folder);
      if (Option.isNone(project)) return [];
      const snapshot = yield* threads.getShellSnapshot({
        projectId: project.value.id,
        unsettledOnly: true,
      });
      return snapshot.threads.map((thread) => ({ projectId: thread.projectId, id: thread.id }));
    },
    (effect, _folder, operation) => effect.pipe(Effect.mapError(failWith(operation))),
  );

  return ProjectWorkspaces.of({
    ensureProject: Effect.fn("ProjectWorkspaces.ensureProject")(function* (input) {
      const id = NodeCrypto.randomUUID();
      // bootstrap returns the project that already owns the folder.
      yield* projects
        .bootstrap({
          commandId: CommandId.make(`harness:project:${id}`),
          projectId: ProjectId.make(id),
          title: input.title,
          workspaceRoot: input.folder,
        })
        .pipe(
          Effect.catchTags({ ProjectConflictError: () => Effect.void }),
          Effect.asVoid,
          Effect.mapError(failWith("ensureProject")),
        );
    }),
    projectFolders: Effect.fn("ProjectWorkspaces.projectFolders")(function* () {
      const shells = yield* projects.listShells().pipe(Effect.mapError(failWith("projectFolders")));
      return shells.map((shell) => ({ folder: shell.workspaceRoot, title: shell.title }));
    }),
    runningSessions: Effect.fn("ProjectWorkspaces.runningSessions")(function* (folder) {
      return (yield* running(folder, "runningSessions")).length;
    }),
    endIdleChats: Effect.fn("ProjectWorkspaces.endIdleChats")(
      function* (folder) {
        const project = yield* projects.getByWorkspaceRoot(folder);
        if (Option.isNone(project)) return true;
        const { threads: chats } = yield* threads.getShellSnapshot({ projectId: project.value.id });
        if (chats.some(isAtWork)) return false;
        const live = yield* projections.getLiveSessionCwds();
        const ended = yield* Effect.forEach(
          chats.filter(({ id }) => live.has(id)),
          Effect.fnUntraced(function* ({ id }) {
            const { providerThreads } = yield* projections.getThreadRecords(id, [
              "providerThreads",
            ]);
            for (const { providerSessionId } of providerThreads) {
              // `releaseUnlessBusy` answers false for a session that is not there, too.
              if (providerSessionId === null || !(yield* sessions.isLive(providerSessionId)))
                continue;
              const isEnded = yield* sessions.releaseUnlessBusy({
                providerSessionId,
                ownProviderThreadIds: [],
                throughRunOrdinal: 0,
                keepIf: threads.getThreadShell(id).pipe(
                  Effect.map((chat) => chat !== null && isAtWork(chat)),
                  Effect.orElseSucceed(() => true),
                ),
                reason: "manual_shutdown",
                detail: "A repository was added to its project.",
              });
              if (!isEnded && (yield* sessions.isLive(providerSessionId))) return false;
            }
            return true;
          }),
          { concurrency: 4 },
        );
        return !ended.includes(false);
      },
      Effect.mapError(failWith("endIdleChats")),
    ),
    stopSessions: Effect.fn("ProjectWorkspaces.stopSessions")(function* (folder) {
      const live = yield* running(folder, "stopSessions");
      yield* Effect.forEach(
        live,
        (thread) =>
          threads
            .interruptThread({
              projectId: thread.projectId,
              commandId: CommandId.make(`harness:unlink:${NodeCrypto.randomUUID()}`),
              threadId: thread.id,
              reason: "Resolver unlinked this project.",
            })
            .pipe(Effect.mapError(failWith("stopSessions"))),
        { discard: true },
      );
      return live.length;
    }),
  });
});

export const layer = Layer.effect(ProjectWorkspaces, make);
