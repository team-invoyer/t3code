// oxlint-disable effecttsgo/node-builtin-import -- randomUUID only makes dispatch command and night-run thread ids unique; nothing replays or seeds them.
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL, DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import type { HarnessCoordinatorState } from "@t3tools/contracts/harnessTools";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { CONTINUE_PROMPT, cutRunStanding } from "../../orchestration-v2/RestartContinuation.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import {
  ThreadLaunchService,
  type ThreadLaunchWorkspaceStrategy,
} from "../../orchestration-v2/ThreadLaunchService.ts";
import {
  isActiveRun,
  ThreadManagementService,
} from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ThreadWorktreeRestore } from "../../workspace/restoreMissingWorktree.ts";
import { findWorktreeThreadIds, TaskFolders } from "../../workspace/TaskFolders.ts";
import { AccountRouter } from "../accounts/AccountRouter.ts";
import { CONTINUE_AFTER_LIMIT } from "../accounts/rollover.ts";
import { checkOwnerRules } from "../accounts/sharedHome.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { ProjectRepositories } from "../projects/ProjectRepositories.ts";
import { copyGitData } from "../repositories/gitData.ts";
import { ownersTicketCodes, ticketCodeOf } from "../tickets/sessionRule.ts";
import { OwnerNotices } from "../waiting/OwnerNotices.ts";
import { HarnessEngine, HarnessEngineError, noteText } from "./HarnessEngine.ts";

// HarnessEngine over T3's orchestration: the supervisor's messages, rollovers, stops and queued
// units become ordinary thread commands, sent as the server (never as the owner). What is meant
// for the owner goes to Waiting on you, never into a thread.

const failWith = (operation: string) => (cause: { readonly message: string }) =>
  new HarnessEngineError({ operation, detail: cause.message });

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
// Harness Settings leaves the model unset for "Claude default": the same model T3 opens Claude with.
const CLAUDE_DEFAULT_MODEL_SELECTION = {
  instanceId: defaultInstanceIdForDriver(CLAUDE_DRIVER),
  model: DEFAULT_MODEL_BY_PROVIDER[CLAUDE_DRIVER] ?? DEFAULT_MODEL,
};

const coordinatorState = (shell: OrchestrationV2ThreadShell): HarnessCoordinatorState =>
  shell.pendingRuntimeRequest !== null
    ? "waiting"
    : shell.activeRunId !== null ||
        backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
      ? "working"
      : "idle";

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService;
  const launches = yield* ThreadLaunchService;
  const sessions = yield* ProviderSessionManagerV2;
  const projects = yield* ProjectService;
  const settings = yield* ServerSettingsService;
  const folders = yield* ProjectFolders;
  const repositories = yield* ProjectRepositories;
  const taskFolders = yield* TaskFolders;
  const worktreeRestore = yield* ThreadWorktreeRestore;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const notices = yield* OwnerNotices;
  const router = yield* Effect.serviceOption(AccountRouter);
  const home = yield* HostProcess.HomeDirectory;

  // Read each time: the rules may be copied while the server runs.
  const whyNoStart = () => Effect.sync(() => checkOwnerRules(home)?.message ?? null);
  /**
   * First in every start of a chat. Its first turn would be refused, and a ticket whose chat is
   * there counts as open.
   */
  const mayStart = Effect.fn("HarnessEngine.mayStart")(function* (operation: string) {
    const detail = yield* whyNoStart();
    if (detail !== null) return yield* new HarnessEngineError({ operation, detail });
  });

  const thread = (threadId: string, operation: string) =>
    threads.getThreadProjection(ThreadId.make(threadId)).pipe(Effect.mapError(failWith(operation)));

  const send = (threadId: string, text: string, label: string, once?: string) => {
    const id = once ?? NodeCrypto.randomUUID();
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
      .pipe(
        Effect.map(({ replayed }) => replayed !== true),
        Effect.mapError(failWith(`send ${label}`)),
      );
  };

  /**
   * After a failed launch: a thread that never came to be leaves nothing behind. One that did may
   * be in its first turn, and keeps its Chrome or its mark as an unattended run.
   */
  const forgetUnlaunched = Effect.fn("HarnessEngine.forgetUnlaunched")(
    function* (threadId: ThreadId) {
      if (Option.isNone(router) || (yield* threads.getThreadShell(threadId)) !== null) return;
      yield* router.value.dropThread(threadId);
    },
    Effect.catch((error) =>
      Effect.logWarning("Resolver: a thread that failed to launch was not forgotten", { error }),
    ),
  );

  /**
   * Where a ticket's chat works: in the project's folder, or in a folder of its own where that one
   * holds several repositories. An archived chat of the ticket left its folder behind: the new one
   * goes on there, on the branch stored with that chat, unless someone still works in it.
   */
  const ticketWorkspace = Effect.fn("HarnessEngine.ticketWorkspace")(function* (
    projectId: ProjectId,
    code: string,
  ): Effect.fn.Return<ThreadLaunchWorkspaceStrategy, HarnessEngineError, FileSystem.FileSystem> {
    const failed = failWith("startTicketSession");
    if (!(yield* repositories.several(projectId).pipe(Effect.mapError(failed)))) {
      return { type: "root" };
    }
    const snapshot = yield* threads.getShellSnapshot({ projectId }).pipe(Effect.mapError(failed));
    const shells = [...snapshot.threads, ...snapshot.archivedThreads];
    const working = shells.flatMap(({ id, archivedAt, worktreePath }) =>
      archivedAt === null && worktreePath !== null ? [{ threadId: id, worktreePath }] : [],
    );
    const earlier = shells
      .filter(
        (shell) =>
          shell.archivedAt !== null &&
          shell.lineage.parentThreadId === null &&
          ticketCodeOf(shell) === code,
      )
      .toSorted(
        (a, b) => DateTime.toEpochMillis(b.createdAt) - DateTime.toEpochMillis(a.createdAt),
      );
    for (const { id, worktreePath, branch } of earlier) {
      if (worktreePath === null || branch === null) continue;
      const folder = yield* taskFolders.find(worktreePath).pipe(Effect.mapError(failed));
      if (folder === null) continue;
      if ((yield* findWorktreeThreadIds(working, folder.root)).length > 0) continue;
      // Tidied away or not, the folder is there before the launch: a project's setup script runs in
      // it ahead of the first turn. What can't come back is reported by that turn, which tries again.
      yield* worktreeRestore.restore({ id, projectId, worktreePath, branch }).pipe(
        // The launch runs the setup script itself; left pending, the turn would run it once more.
        Effect.andThen(worktreeRestore.setupDone(worktreePath)),
        Effect.ignore({ log: "Warn" }),
      );
      return { type: "existing_worktree", worktreePath, branch };
    }
    return { type: "worktree", baseRef: "HEAD", branch: `feature/${code}`, repositories: [] };
  });

  const startTicketSession = Effect.fn("HarnessEngine.startTicketSession")(function* (input: {
    readonly code: string;
    readonly title: string;
    readonly folder: string;
    readonly unattended: boolean;
    readonly firstMessage?: string;
  }) {
    yield* mayStart("startTicketSession");
    const project = yield* projects
      .getByWorkspaceRoot(input.folder)
      .pipe(Effect.mapError(failWith("startTicketSession")));
    if (Option.isNone(project)) {
      return yield* new HarnessEngineError({
        operation: "startTicketSession",
        detail: `no project at ${input.folder}`,
      });
    }
    const workspaceStrategy = yield* ticketWorkspace(project.value.id, input.code).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failWith("startTicketSession")),
    );
    // Marked before it exists, so its first turn already runs without Chrome on a token account.
    const threadId = ThreadId.make(
      `thread:${input.unattended ? "harness-night" : "harness-ticket"}:${NodeCrypto.randomUUID()}`,
    );
    if (input.unattended && Option.isSome(router)) {
      yield* router.value
        .markUnattended(threadId)
        .pipe(Effect.mapError(failWith("startTicketSession")));
    }
    const launched = yield* launches
      .launch({
        commandId: CommandId.make(`harness:ticket:${input.code}:${NodeCrypto.randomUUID()}`),
        threadId,
        projectId: project.value.id,
        title: input.title,
        modelSelection: current.defaultModelSelection ?? CLAUDE_DEFAULT_MODEL_SELECTION,
        runtimeMode: current.defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy,
        ticketCode: input.code,
        initialMessage: { text: input.firstMessage ?? input.code, attachments: [] },
        // The owner's Start click is their own first turn; the night queue's is the server's.
        ...(input.unattended
          ? { createdBy: "agent" as const, creationSource: "server" as const }
          : { createdBy: "user" as const, creationSource: "web" as const }),
      })
      .pipe(
        Effect.onError(() => forgetUnlaunched(threadId)),
        Effect.mapError(failWith("startTicketSession")),
      );
    return launched.threadId as string;
  });

  // The newest open root session per ticket; a rollover leaves the older one unarchived.
  const coordinators = Effect.fn("HarnessEngine.ticketCoordinators")(function* () {
    const { threads: shells } = yield* threads
      .getShellSnapshot({ location: "active" })
      .pipe(Effect.mapError(failWith("ticketCoordinators")));
    const newest = new Map<string, OrchestrationV2ThreadShell>();
    for (const shell of shells) {
      if (
        shell.archivedAt !== null ||
        shell.lineage.parentThreadId !== null ||
        !isListedThreadLineage(shell.lineage)
      ) {
        continue;
      }
      const code = ticketCodeOf(shell);
      const seen = code === null ? undefined : newest.get(code);
      if (
        code !== null &&
        (seen === undefined || DateTime.isGreaterThan(shell.createdAt, seen.createdAt))
      ) {
        newest.set(code, shell);
      }
    }
    return Array.from(newest, ([code, shell]) => ({
      code,
      threadId: shell.id as string,
      state: coordinatorState(shell),
    }));
  });

  /** The coordinator each ticket's Continue launched last, until the shells show it. */
  const launchedFor = new Map<string, string>();
  const ticketLocks = new Map<string, Semaphore.Semaphore>();
  const ticketLock = (code: string) => {
    let lock = ticketLocks.get(code);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      ticketLocks.set(code, lock);
    }
    return lock;
  };

  return HarnessEngine.of({
    sendMessage: Effect.fn("HarnessEngine.sendMessage")(function* (input) {
      // An agent's message can't carry this label (`withMessageSenderNote`).
      return yield* send(input.threadId, noteText(input.text), input.kind, input.once);
    }),

    replaceNote: Effect.fn("HarnessEngine.replaceNote")(function* ({ threadId, begins, text }) {
      const failed = failWith("replaceNote");
      const id = ThreadId.make(threadId);
      const { runs } = yield* threads.getThreadRecords(id, ["runs"]).pipe(Effect.mapError(failed));
      const queued = runs.filter((run) => run.status === "queued");
      if (queued.length === 0) return false;
      const { messages } = yield* threads
        .getThreadRecords(id, ["messages"], {
          messageIds: queued.map((run) => run.userMessageId),
        })
        .pipe(Effect.mapError(failed));
      const note = messages.findLast((message) => message.text.startsWith(noteText(begins)));
      const unread = queued.find((run) => run.userMessageId === note?.id);
      if (unread === undefined) return false;
      return yield* orchestrator
        .dispatch({
          type: "queued-run.edit",
          commandId: CommandId.make(`harness:replaceNote:${NodeCrypto.randomUUID()}`),
          threadId: id,
          runId: unread.id,
          text: noteText(text),
        })
        .pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logInfo("A note was read before it could be replaced", { error }).pipe(
              Effect.as(false),
            ),
          ),
        );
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

    closeSession: Effect.fn("HarnessEngine.closeSession")(function* ({ threadId, force }) {
      const shell = yield* threads
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.mapError(failWith("closeSession")));
      if (shell === null) return true;
      const projection = yield* thread(threadId, "closeSession");
      if (!force && projection.runs.some(isActiveRun)) return false;
      const providerSessionId = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      )?.providerSessionId;
      // `releaseUnlessBusy` answers false for a session that is not there, as for a busy one.
      if (providerSessionId == null || !(yield* sessions.isLive(providerSessionId))) return true;
      const input = {
        providerSessionId,
        reason: "manual_shutdown",
        detail: "Claude sign-in changed.",
      } as const;
      return yield* (
        force
          ? sessions.release(input).pipe(Effect.as(true))
          : sessions.releaseUnlessBusy({ ...input, ownProviderThreadIds: [], throughRunOrdinal: 0 })
      ).pipe(Effect.mapError(failWith("closeSession")));
    }),

    startRolledThread: Effect.fn("HarnessEngine.startRolledThread")(function* (input) {
      yield* mayStart("startRolledThread");
      const from = (yield* thread(input.fromThreadId, "startRolledThread")).thread;
      const code = ticketCodeOf(from);
      const threadId = ThreadId.make(`thread:harness-rollover:${NodeCrypto.randomUUID()}`);
      if (Option.isSome(router)) {
        yield* router.value
          .carryChrome(from.id, threadId)
          .pipe(Effect.mapError(failWith("startRolledThread")));
      }
      const launched = yield* launches
        .launch({
          commandId: CommandId.make(`harness:rollover:${NodeCrypto.randomUUID()}`),
          threadId,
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
        .pipe(
          Effect.onError(() => forgetUnlaunched(threadId)),
          Effect.mapError(failWith("startRolledThread")),
        );
      return launched.threadId as string;
    }),

    stopThread: Effect.fn("HarnessEngine.stopThread")(function* (threadId) {
      const { thread: current } = yield* thread(threadId, "stopThread");
      yield* threads
        .interruptThread({
          projectId: current.projectId,
          commandId: CommandId.make(`harness:stop:${NodeCrypto.randomUUID()}`),
          threadId: current.id,
          reason: "Resolver rolled this session over.",
        })
        .pipe(Effect.asVoid, Effect.mapError(failWith("stopThread")));
    }),

    // A delegation needs its coordinator's live run, so the coordinator delegates it again.
    launchUnit: Effect.fn("HarnessEngine.launchUnit")(function* (unit) {
      yield* send(
        unit.coordinatorThreadId,
        `[Resolver: unit board] The folder is free: a queued unit of ${unit.ticket} may start now. Call delegate_task again with this title and this prompt of yours:\n\nTitle: ${unit.title}\n\n${unit.brief}`,
        "unit",
      );
    }),

    whyNoStart,

    startTicketSession,

    startLiveStep: Effect.fn("HarnessEngine.startLiveStep")(function* (input) {
      yield* mayStart("startLiveStep");
      const failed = failWith("startLiveStep");
      const project = yield* projects
        .getByWorkspaceRoot(input.folder)
        .pipe(Effect.mapError(failed));
      if (Option.isNone(project)) {
        return yield* new HarnessEngineError({
          operation: "startLiveStep",
          detail: `no project at ${input.folder}`,
        });
      }
      const { id: projectId } = project.value;
      if (
        input.commit !== null &&
        (yield* repositories.several(projectId).pipe(Effect.mapError(failed)))
      ) {
        return yield* new HarnessEngineError({
          operation: "startLiveStep",
          detail: "a project with several repositories runs its commands from its own computer",
        });
      }
      const current = yield* settings.getSettings.pipe(Effect.mapError(failed));
      const id = NodeCrypto.randomUUID();
      yield* launches
        .launch({
          commandId: CommandId.make(`harness:live:${id}`),
          threadId: ThreadId.make(input.threadId),
          projectId,
          title: input.title,
          titleRenamed: true,
          ticketCode: input.ticket,
          modelSelection: current.defaultModelSelection ?? CLAUDE_DEFAULT_MODEL_SELECTION,
          runtimeMode: current.defaultRuntimeMode,
          interactionMode: "default",
          workspaceStrategy:
            input.commit === null
              ? { type: "root" }
              : { type: "worktree", baseRef: input.commit, branch: `live/${id}` },
          initialMessage: { text: input.prompt, attachments: [] },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failed));
    }),

    ticketCoordinators: coordinators,

    continueTicketSession: Effect.fn("HarnessEngine.continueTicketSession")(function* (input) {
      return yield* ticketLock(input.code).withPermits(1)(
        Effect.gen(function* () {
          const open = (yield* coordinators()).find((entry) => entry.code === input.code);
          if (open !== undefined) return { threadId: open.threadId, reopened: true };
          // The shells show a launched thread only once its projection catches up.
          const launched = launchedFor.get(input.code);
          if (launched !== undefined) {
            const known = yield* threads
              .getThreadShell(ThreadId.make(launched))
              .pipe(Effect.mapError(failWith("continueTicketSession")));
            // Not shown yet, or shown but not yet listed: it is still the ticket's coordinator.
            if (known === null || (known.archivedAt === null && known.deletedAt == null)) {
              return { threadId: launched, reopened: true };
            }
            launchedFor.delete(input.code);
          }
          const threadId = yield* startTicketSession({ ...input, unattended: false });
          launchedFor.set(input.code, threadId);
          return { threadId, reopened: false };
        }),
      );
    }),

    notifyOwner: Effect.fn("HarnessEngine.notifyOwner")(function* (input) {
      const chat =
        input.nameChat === true && input.threadId !== null
          ? yield* threads
              .getThreadShell(ThreadId.make(input.threadId))
              .pipe(Effect.orElseSucceed(() => null))
          : null;
      const item = chat === null ? input : { ...input, title: `${input.title}: ${chat.title}` };
      yield* notices.put(item).pipe(Effect.mapError(failWith("notifyOwner")));
    }),

    withdrawOwnerNotice: Effect.fn("HarnessEngine.withdrawOwnerNotice")(function* (topic) {
      yield* notices.withdraw(topic).pipe(Effect.mapError(failWith("withdrawOwnerNotice")));
    }),

    cutStanding: Effect.fn("HarnessEngine.cutStanding")(function* (cut) {
      return yield* cutRunStanding(
        threads.getThreadRecords,
        ThreadId.make(cut.threadId),
        RunId.make(cut.runId),
      ).pipe(Effect.mapError(failWith("cutStanding")));
    }),

    lastFailedRun: Effect.fn("HarnessEngine.lastFailedRun")(function* (threadId) {
      const { runs } = yield* threads
        .getThreadRecords(ThreadId.make(threadId), ["runs"])
        .pipe(Effect.mapError(failWith("lastFailedRun")));
      const latest = latestExecutedRun(runs);
      return latest?.status === "failed" ? latest.id : null;
    }),

    // Its ids come from the run, so asking again after a restart sends no second message. The
    // orchestrator refuses it once the thread was stopped, closed or moved on.
    continueCut: Effect.fn("HarnessEngine.continueCut")(function* ({ threadId, runId }, reason) {
      const text =
        reason === "limit"
          ? CONTINUE_AFTER_LIMIT
          : `The connection to Claude was lost and is back. ${CONTINUE_PROMPT}`;
      yield* orchestrator
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`harness:cut:${runId}`),
          threadId: ThreadId.make(threadId),
          messageId: MessageId.make(`message:harness:cut:${runId}`),
          text,
          notification: {
            source: { kind: "system" },
            outcome: "updated",
            summary:
              reason === "limit"
                ? "An account has room and this turn goes on"
                : "The connection to Claude is back and this turn goes on",
            detail: text,
          },
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
          restartContinuationOfRunId: RunId.make(runId),
        })
        .pipe(Effect.asVoid, Effect.mapError(failWith("continueCut")));
    }),

    releaseCut: Effect.fn("HarnessEngine.releaseCut")(function* ({ threadId, runId }) {
      yield* orchestrator
        .recoverDelegatedTask(ThreadId.make(threadId), { sourceRunId: RunId.make(runId) })
        .pipe(Effect.mapError(failWith("releaseCut")));
    }),

    ticketFolder: Effect.fn("HarnessEngine.ticketFolder")(
      function* (threadId) {
        const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
        if (shell === null || shell.worktreePath === null) return null;
        const folder = yield* taskFolders.find(shell.worktreePath);
        if (folder === null || !(yield* repositories.several(shell.projectId))) return null;
        const { parentThreadId } = shell.lineage;
        const parent =
          parentThreadId === null ? null : yield* threads.getThreadShell(parentThreadId);
        const parentFolder =
          parent === null || parent.worktreePath === null
            ? null
            : yield* taskFolders.find(parent.worktreePath);
        const own = parentThreadId !== null && parentFolder?.root !== folder.root;
        return {
          projectFolder: folder.projectRoot,
          repositories: (yield* repositories.list(shell.projectId)).map(({ name }) => name),
          ownCopies: own
            ? folder.repositories.map((copy) =>
                path.relative(folder.projectPath, copy.worktreePath),
              )
            : [],
          gitData: (yield* Effect.forEach(folder.repositories, copyGitData)).filter(
            (copy) => copy !== null,
          ),
        };
      },
      Effect.mapError(failWith("ticketFolder")),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    ),

    linkedTickets: Effect.fn("HarnessEngine.linkedTickets")(
      function* (threadId) {
        const id = ThreadId.make(threadId);
        const own = yield* threads.getThreadShell(id);
        if (own === null) return [];
        const { parentThreadId } = own.lineage;
        const others = yield* Effect.forEach(
          [
            ...(parentThreadId === null ? [] : [parentThreadId]),
            ...(yield* threads.listAppOwnedChildThreadIds(id)),
          ],
          (other) => threads.getThreadShell(other),
        );
        return [...new Set([own, ...others].flatMap((shell) => ownersTicketCodes(shell ?? {})))];
      },
      Effect.mapError(failWith("linkedTickets")),
    ),

    mainRepositories: Effect.fn("HarnessEngine.mainRepositories")(
      function* (threadId) {
        const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
        if (shell === null || shell.worktreePath !== null) return [];
        return yield* Effect.forEach(yield* repositories.list(shell.projectId), ({ folder }) => {
          const git = path.join(folder, ".git");
          return fileSystem.realPath(git).pipe(Effect.orElseSucceed(() => git));
        });
      },
      Effect.mapError(failWith("mainRepositories")),
    ),

    projectFolder: Effect.fn("HarnessEngine.projectFolder")(function* (id) {
      return yield* folders.folderFor(id).pipe(Effect.mapError(failWith("projectFolder")));
    }),
  });
});
