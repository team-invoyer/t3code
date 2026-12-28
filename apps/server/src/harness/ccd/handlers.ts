import {
  CommandId,
  type GitCommandError,
  OrchestratorMcpFailure,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import type { CcdPlanItem, CcdSessionRow, CcdTurnEvent } from "@t3tools/contracts/harnessCcd";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { ProjectRepositories } from "../projects/ProjectRepositories.ts";
import {
  copyHolds,
  type GitRun,
  isBranchName,
  mainFolderRefusal,
  TicketCopies,
} from "../repositories/TicketCopies.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { HarnessEngine, pushNoticeTopic } from "../units/HarnessEngine.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import { CcdSessionMgmtToolkit, CcdSessionToolkit, CcdTurnToolkit } from "./tools.ts";

export type { GitRun };

type Shell = OrchestrationV2ThreadShell;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The app could not read this session.",
  });
const event = (value: CcdTurnEvent) => ({ ok: true, event: value });

const sessionRow = (shell: Shell): CcdSessionRow => ({
  session_id: shell.id,
  title: shell.title,
  state:
    shell.pendingRuntimeRequest !== null
      ? "needs_input"
      : shell.activeRunId !== null
        ? "working"
        : "idle",
  branch: shell.branch,
  worktree_path: shell.worktreePath,
  parent_session_id: shell.lineage.parentThreadId,
  archived: shell.archivedAt !== null,
});

/** The plan after one update_plan call; `null` when there is no list to change. */
function nextPlan(
  current: ReadonlyArray<CcdPlanItem> | undefined,
  input: {
    readonly items?: ReadonlyArray<CcdPlanItem> | undefined;
    readonly advance?: boolean | undefined;
    readonly done?: ReadonlyArray<number> | undefined;
    readonly start?: number | undefined;
  },
): ReadonlyArray<CcdPlanItem> | null {
  if (input.items !== undefined) return input.items;
  if (current === undefined) return null;
  const items = current.map((item) => ({ ...item }));
  if (input.advance === true) {
    const active = items.findIndex((item) => item.status === "in_progress");
    if (active >= 0) items[active]!.status = "completed";
    const next = items.findIndex((item, at) => at > active && item.status === "pending");
    if (next >= 0) items[next]!.status = "in_progress";
  }
  for (const step of input.done ?? []) {
    if (items[step - 1] !== undefined) items[step - 1]!.status = "completed";
  }
  if (input.start !== undefined && items[input.start - 1] !== undefined) {
    for (const item of items) if (item.status === "in_progress") item.status = "pending";
    items[input.start - 1]!.status = "in_progress";
  }
  return items;
}

/** The branch checked out in `cwd`; `null` when it cannot be read or HEAD is detached. */
export const checkedOutBranch = Effect.fn("Ccd.checkedOutBranch")(function* (
  run: GitRun,
  cwd: string | undefined,
) {
  if (cwd === undefined) return null;
  const head = yield* run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).pipe(Effect.option);
  if (head._tag === "None" || head.value.exitCode !== 0) return null;
  const branch = head.value.stdout.trim();
  return branch === "" || branch === "HEAD" ? null : branch;
});

const removedNote = (branch: string | null) =>
  branch === null
    ? "Its worktree was removed."
    : `Its worktree was removed; its branch ${branch} is kept.`;

/**
 * F8: an archived session's worktree goes only when nothing lives only there: clean, no ignored
 * dotfile, and what it has checked out merged into the coordinator's branch. The branch itself is
 * always kept.
 */
export const disposeWorktree = Effect.fn("Ccd.disposeWorktree")(function* (input: {
  readonly run: GitRun;
  readonly remove: (cwd: string, path: string) => Effect.Effect<void, GitCommandError>;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  /** The branch the coordinator has checked out now, read from git. */
  readonly parentBranch: string | null;
}) {
  const kept = (note: string) => ({ worktree: "kept" as const, note });
  const path = input.worktreePath;
  if (path === null) return { worktree: "none" as const, note: "It had no worktree of its own." };
  const holds = yield* copyHolds({
    run: input.run,
    copy: path,
    savedIn: input.parentBranch === null ? null : `refs/heads/${input.parentBranch}`,
  });
  if (holds.length > 0) {
    const said = holds.map((hold) => {
      switch (hold.kind) {
        case "unread":
          return `Its worktree at ${path} could not be read, so it was kept.`;
        case "changes":
          return `Its worktree at ${path} has changes that are not committed, so it was kept.`;
        case "files":
          return `Its worktree at ${path} was kept: ignored files: ${hold.names.join(", ")}.`;
        case "unknown":
          return `Its worktree at ${path} was kept: your own branch could not be read, so its merge is unknown.`;
        case "unsaved":
          return `What its worktree at ${path} has checked out is not merged into ${input.parentBranch}, so it was kept.`;
      }
    });
    return kept(said.join(" "));
  }
  const common = yield* input
    .run(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    .pipe(Effect.option);
  if (common._tag === "None" || common.value.exitCode !== 0) {
    return kept(`Its repository could not be found, so its worktree at ${path} was kept.`);
  }
  const root = common.value.stdout.trim().replace(/\/\.git\/?$/u, "");
  const removed = yield* input.remove(root, path).pipe(Effect.option);
  return removed._tag === "None"
    ? kept(`Git did not remove its worktree at ${path}, so it was kept.`)
    : {
        worktree: "removed" as const,
        note: removedNote(input.branch),
      };
});

/**
 * Why start_session may not use these branches, or `null`: each must be a valid branch name
 * (`git check-ref-format --branch`), and the new one must not exist unless it is the source.
 */
export const branchRefusal = Effect.fn("Ccd.branchRefusal")(function* (
  run: GitRun,
  cwd: string | undefined,
  input: { readonly branch: string | undefined; readonly source: string | undefined },
) {
  for (const [name, value] of [
    ["branch_name", input.branch],
    ["source_branch", input.source],
  ] as const) {
    if (value === undefined) continue;
    if (cwd === undefined) {
      return `Your folder could not be read, so ${name} cannot be checked. Leave it out.`;
    }
    if (!(yield* isBranchName(run, cwd, value))) {
      return `${name} ${value} is not a valid branch name.`;
    }
  }
  if (input.branch === undefined || input.branch === input.source || cwd === undefined) return null;
  const exists = yield* run(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${input.branch}`,
  ]).pipe(Effect.option);
  return exists._tag === "Some" && exists.value.exitCode === 0
    ? `Branch ${input.branch} already exists. Name a new branch, or leave branch_name out.`
    : null;
});

const makeShared = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const run: GitRun = (cwd, args) =>
    git.execute({ operation: "Ccd.session", cwd, args, allowNonZeroExit: true });
  /** The folder the session works in: its worktree, else its project's root. */
  const folderOf = (self: Shell) =>
    self.worktreePath === null
      ? projects.getById(self.projectId).pipe(
          Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot),
          Effect.orElseSucceed(() => undefined),
        )
      : Effect.succeed(self.worktreePath);
  const shellOf = (id: ThreadId) =>
    threads.getThreadShell(id).pipe(
      Effect.mapError(unavailable),
      Effect.map((shell) => (shell === null || shell.deletedAt !== null ? null : shell)),
    );
  const caller = Effect.fn("Ccd.caller")(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const invocation = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
    const self = yield* shellOf(invocation.thread.threadId);
    if (self === null) return yield* unavailable();
    return { scope: invocation, self };
  });
  const childrenOf = (id: ThreadId) =>
    threads.listAppOwnedChildThreadIds(id).pipe(Effect.mapError(unavailable));
  /** F9: the caller's parent, the sessions it started and their siblings; never itself. */
  const family = Effect.fn("Ccd.family")(function* (self: Shell) {
    const parent = self.lineage.parentThreadId;
    const ids = new Set<ThreadId>([
      ...(parent === null ? [] : [parent, ...(yield* childrenOf(parent))]),
      ...(yield* childrenOf(self.id)),
    ]);
    ids.delete(self.id);
    const shells: Array<Shell> = [];
    for (const id of ids) {
      const shell = yield* shellOf(id);
      if (shell !== null) shells.push(shell);
    }
    return shells;
  });
  const member = Effect.fn("Ccd.member")(function* (self: Shell, sessionId: string) {
    const id = sessionId === "parent" ? self.lineage.parentThreadId : ThreadId.make(sessionId);
    const found = (yield* family(self)).find((shell) => shell.id === id);
    if (found === undefined) {
      return yield* invalid(
        `${sessionId} is not a session of your family (your parent, the sessions you started and their siblings).`,
      );
    }
    return found;
  });
  return { threads, caller, family, member, folderOf, git, run };
});

const makeSession = Effect.gen(function* () {
  const { caller, folderOf, run } = yield* makeShared;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const engine = yield* HarnessEngine;
  const projects = yield* ProjectService.ProjectService;
  const repositories = yield* ProjectRepositories;
  const ticketCopies = yield* TicketCopies;
  const path = yield* Path.Path;
  const refused = (error: { readonly message: string }) => invalid(error.message);
  const elsewhere = (what: string) =>
    invalid(
      `Resolver starts sessions only in this project on this computer; ${what} is not supported. Leave it out.`,
    );

  /** With one repository `cwd` says nothing new, so it may only name the project itself. */
  const requireProjectItself = Effect.fn("Ccd.requireProjectItself")(function* (
    self: Shell,
    cwd: string,
  ) {
    const project = yield* projects.getById(self.projectId).pipe(Effect.mapError(unavailable));
    const root = path.resolve(Option.getOrUndefined(project)?.workspaceRoot ?? "/");
    if (cwd !== path.basename(root) && path.resolve(root, cwd) !== root) {
      return yield* elsewhere("cwd");
    }
  });

  /** The ticket's copy an own worktree is made of, and what it is cut from there. */
  const copyFor = Effect.fn("Ccd.copyFor")(function* (
    self: Shell,
    input: {
      readonly cwd?: string | undefined;
      readonly branch_name?: string | undefined;
      readonly source_branch?: string | undefined;
    },
  ) {
    const copies = yield* ticketCopies.list(self.id).pipe(Effect.mapError(refused));
    if (copies === null) return yield* invalid(mainFolderRefusal(ticketCodeOf(self)));
    const missing = (what: string) =>
      invalid(`This ticket has no copy of ${what} yet. Call add_repository first.`);
    if (input.cwd === undefined) {
      return yield* copies.length === 0
        ? missing("a repository")
        : invalid(
            `This project has several repositories. Name the one the session works on with cwd, one of: ${copies.map(({ repository }) => repository.name).join(", ")}.`,
          );
    }
    const repository = yield* repositories
      .resolve(self.projectId, input.cwd)
      .pipe(Effect.mapError(refused));
    const copy = copies.find((entry) => entry.repository.folder === repository.folder);
    if (copy === undefined) return yield* missing(repository.name);
    const refusal = yield* branchRefusal(run, copy.path, {
      branch: input.branch_name,
      source: input.source_branch,
    });
    if (refusal !== null) return yield* invalid(refusal);
    const wanted = input.source_branch ?? self.branch;
    if (wanted === null) {
      return yield* invalid("Your chat has no branch to cut from. Name one with source_branch.");
    }
    // T3 starts from another branch when it does not find this one, so it has to be there.
    const source = wanted.replace(/^origin\//u, "");
    const found = yield* Effect.findFirst(
      [`refs/heads/${source}`, `refs/remotes/origin/${source}`],
      (ref) =>
        run(copy.path, ["rev-parse", "--verify", "--quiet", ref]).pipe(
          Effect.map(({ exitCode }) => exitCode === 0),
          Effect.orElseSucceed(() => false),
        ),
    );
    if (Option.isNone(found)) {
      return yield* invalid(`source_branch ${source} does not exist in ${repository.name}.`);
    }
    return {
      baseRef: source,
      repository: { name: repository.name, path: repository.folder, copy: copy.path },
    };
  });

  /** What a session that shares the caller's folder is told of the repository it is meant for. */
  const sharedPlace = Effect.fn("Ccd.sharedPlace")(function* (self: Shell, cwd: string) {
    const repository = yield* repositories.resolve(self.projectId, cwd);
    const copy = (yield* ticketCopies.list(self.id))?.find(
      (entry) => entry.repository.folder === repository.folder,
    );
    return copy === undefined
      ? `Look at ${repository.name}, in ${repository.folder}: read it, never change it.`
      : `Work on ${repository.name}, in ${copy.path}.`;
  }, Effect.mapError(refused));

  return {
    start_session: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, self } = yield* caller();
        if (self.lineage.relationshipToParent === "subagent") {
          return yield* invalid(
            "A sub-session cannot start sessions. Park the work and report it in your final message; your coordinator decides.",
          );
        }
        if ((input.initiation ?? "user_asked") !== "user_asked") {
          return yield* invalid(
            "Resolver starts only sessions with initiation user_asked. Name the proposed work in your reply instead of a card.",
          );
        }
        if (input.context === "fork") {
          return yield* invalid(
            'Resolver has no forked sessions. Use context "fresh" with a self-contained prompt and background.',
          );
        }
        const unsupported = (
          [
            "target",
            "host",
            "preset",
            "environment",
            "repository",
            "proposal_id",
            "permission_mode",
          ] as const
        ).filter((key) => input[key] !== undefined);
        if (unsupported.length > 0) return yield* elsewhere(unsupported.join(", "));
        const worktree = input.use_worktree !== false;
        const several = yield* repositories.several(self.projectId).pipe(Effect.mapError(refused));
        if (!several && input.cwd !== undefined) yield* requireProjectItself(self, input.cwd);
        const copy = several && worktree ? yield* copyFor(self, input) : null;
        if (worktree && !several) {
          const refusal = yield* branchRefusal(run, yield* folderOf(self), {
            branch: input.branch_name,
            source: input.source_branch,
          });
          if (refusal !== null) return yield* invalid(refusal);
        }
        const place =
          several && !worktree && input.cwd !== undefined
            ? yield* sharedPlace(self, input.cwd)
            : undefined;
        const title = input.title ?? input.name;
        const result = yield* orchestrator
          .delegateTask(scope, {
            task: [place, input.background, input.prompt]
              .filter((part) => part !== undefined)
              .join("\n\n"),
            ...(title === undefined ? {} : { title }),
            isolation: worktree ? "worktree" : "shared",
            mode: "async",
            ...(input.model === undefined ? {} : { target: { model: input.model } }),
          })
          .pipe(
            Effect.provideService(
              OrchestratorMcpService.DelegatedWorktree,
              // Always given, so delegateTask knows start_session called and names it.
              worktree ? { branch: input.branch_name, baseRef: input.source_branch, ...copy } : {},
            ),
          );
        if (result.childThreadId === null) {
          return yield* invalid("The session did not start here.");
        }
        return {
          session_id: result.childThreadId,
          title: title ?? "",
          status: result.status,
          note: `${worktree ? "It works in its own worktree. " : ""}When it ends a turn you get a note quoting its final report. Message it with mcp__ccd_session_mgmt__send_message.${input.effort === undefined ? "" : " effort is not supported here and was left at yours."}${input.wake_when_done === undefined ? "" : " wake_when_done is not supported here: you get the note whenever it ends a turn."}`,
        };
      }),
    ),
    dismiss_task: McpToolAccess.actsAsCaller(() => Effect.succeed({ dismissed: true })),
    mark_chapter: McpToolAccess.actsAsCaller((input) =>
      Effect.succeed(
        event({
          type: "turn.chapter",
          title: input.title,
          ...(input.summary === undefined ? {} : { summary: input.summary }),
        }),
      ),
    ),
    PushNotification: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const code = ticketCodeOf(self);
        // An agent's words are always shown as its session's, never as the app's.
        yield* engine
          .notifyOwner({
            topic: pushNoticeTopic(self.id),
            title: `${code === null ? self.title : code}: ${input.message}`.slice(0, 200),
            body: `From the session "${self.title}".`,
            threadId: self.id,
          })
          .pipe(Effect.mapError(unavailable));
        return event({
          type: "owner.notify",
          message: input.message,
          ...(input.status === undefined ? {} : { status: input.status }),
        });
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof CcdSessionToolkit.tools>;
});

const makeSessionMgmt = Effect.gen(function* () {
  const { threads, caller, family, member, folderOf, git, run } = yield* makeShared;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const ticketCopies = yield* TicketCopies;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  /** `disposeWorktree` for a session whose folder holds its copies: the folder goes as a whole. */
  const disposeFolder = Effect.fn("Ccd.disposeFolder")(function* (target: Shell) {
    const { removed, reasons } = yield* ticketCopies
      .tidy(target.id)
      .pipe(Effect.catch((error) => Effect.succeed({ removed: false, reasons: [error.message] })));
    return removed
      ? {
          worktree: "removed" as const,
          note: removedNote(target.branch),
        }
      : {
          worktree: "kept" as const,
          note: `Its folder at ${target.worktreePath} was kept: ${reasons.join("; ") || "another chat works in it, or it is gone already"}.`,
        };
  });
  return {
    send_message: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, self } = yield* caller();
        const target = yield* member(self, input.session_id);
        // Sent as the caller's (agent, mcp): never a human turn, and approval lines are stripped.
        yield* orchestrator.sendToThread(scope, {
          threadId: target.id,
          message: input.message,
          mode: "auto",
        });
        // An ended unit given a new turn works again on the board.
        const board = yield* Effect.serviceOption(UnitBoard);
        if (Option.isSome(board)) {
          yield* board.value.threadResumed(target.id).pipe(Effect.mapError(unavailable));
        }
        return { delivered: true, session_id: target.id };
      }),
    ),
    list_events: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, self } = yield* caller();
        const target = yield* member(self, input.session_id);
        const before = input.before_uuid === undefined ? undefined : Number(input.before_uuid);
        if (before !== undefined && !(Number.isInteger(before) && before >= 0)) {
          return yield* invalid("before_uuid is not a cursor this tool gave.");
        }
        const page = yield* orchestrator.readThread(scope, {
          threadId: target.id,
          view: "messages",
          limit: input.limit ?? 40,
          ...(before === undefined ? {} : { beforePosition: before }),
        });
        const lines = [...page.items]
          .sort((a, b) => a.position - b.position)
          .map((item) => {
            const who =
              item.createdBy === "user" ? "user" : item.createdBy === "agent" ? "agent" : item.type;
            return `[${who}] ${item.title === null ? "" : `${item.title}: `}${item.text ?? ""}`;
          });
        return {
          session_id: target.id,
          transcript: lines.join("\n\n"),
          before_uuid:
            page.earlierPosition === undefined || page.earlierPosition === null
              ? null
              : String(page.earlierPosition),
        };
      }),
    ),
    list_sessions: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const rows = (yield* family(self))
          .filter((shell) => input.include_archived === true || shell.archivedAt === null)
          .map(sessionRow);
        return { sessions: rows.slice(0, input.limit ?? 20) };
      }),
    ),
    get_session: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        return sessionRow(
          input.session_id === "self" ? self : yield* member(self, input.session_id),
        );
      }),
    ),
    archive_session: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const target = yield* member(self, input.session_id);
        if (target.lineage.parentThreadId !== self.id) {
          return yield* invalid("You can archive only the sessions you started.");
        }
        const state = sessionRow(target).state;
        if (state !== "idle") {
          return yield* invalid(
            `${target.title} is ${state === "working" ? "still working" : "waiting for an answer"}; archive it once it is idle.`,
          );
        }
        const ownFolder = yield* folderOf(self);
        const real = (folder: string) =>
          fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));
        // Its thread is archived; the folder is the caller's too, so it stays.
        const inMyFolder =
          target.worktreePath !== null &&
          ownFolder !== undefined &&
          (yield* real(target.worktreePath)) === (yield* real(ownFolder));
        if (target.archivedAt === null) {
          const commandId = CommandId.make(
            `ccd:archive:${yield* (yield* SecureRandom.SecureRandom).uuidV4()}`,
          );
          yield* threads
            .dispatch({ type: "thread.archive", commandId, threadId: target.id })
            .pipe(Effect.mapError(unavailable));
        }
        // The session is archived by now, so what can't be read only keeps its folder.
        const inTicketFolder =
          (yield* ticketCopies.list(target.id).pipe(Effect.orElseSucceed(() => null))) !== null;
        const disposal = inMyFolder
          ? { worktree: "kept" as const, note: "Worktree kept: it is your folder." }
          : inTicketFolder
            ? yield* disposeFolder(target)
            : yield* disposeWorktree({
                run,
                remove: (cwd, path) => git.removeWorktree({ cwd, path, force: false }),
                worktreePath: target.worktreePath,
                branch: target.branch,
                parentBranch: yield* checkedOutBranch(run, ownFolder),
              });
        const board = yield* Effect.serviceOption(UnitBoard);
        if (Option.isSome(board)) {
          yield* board.value.threadArchived(target.id).pipe(Effect.mapError(unavailable));
        }
        return { archived: true, ...disposal };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof CcdSessionMgmtToolkit.tools>;
});

const makeTurn = Effect.gen(function* () {
  const { caller } = yield* makeShared;
  // Kept in memory: after a server restart the next update_plan sends its items again.
  const plans = new Map<string, ReadonlyArray<CcdPlanItem>>();
  return {
    update_plan: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { self } = yield* caller();
        const items = nextPlan(plans.get(self.id), input);
        if (items === null) {
          return yield* invalid("There is no plan yet: send the whole plan as items first.");
        }
        plans.set(self.id, items);
        return event({
          type: "turn.plan",
          ...(input.intro === undefined ? {} : { intro: input.intro }),
          items,
        });
      }),
    ),
    wrap_up: McpToolAccess.actsAsCaller((input) =>
      Effect.succeed(
        event({
          type: "turn.wrapUp",
          recap: input.recap,
          ...(input.ask === undefined ? {} : { ask: input.ask }),
          actions: input.actions ?? [],
          ...(input.blocked === undefined ? {} : { blocked: input.blocked }),
        }),
      ),
    ),
  } satisfies McpToolAccess.Handlers<typeof CcdTurnToolkit.tools>;
});

export const sessionLayer = McpToolAccess.toLayer(CcdSessionToolkit, makeSession);
export const sessionMgmtLayer = McpToolAccess.toLayer(CcdSessionMgmtToolkit, makeSessionMgmt);
export const turnLayer = McpToolAccess.toLayer(CcdTurnToolkit, makeTurn);
