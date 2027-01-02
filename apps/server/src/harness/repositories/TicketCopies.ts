import { CommandId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GitCommandError } from "@t3tools/contracts/git";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { forkParked } from "../../serverActivation.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { gitlinksIn } from "../../vcs/nestedRepositories.ts";
import { WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../../vcs/VcsProcess.ts";
import { isWithinRoot } from "../../workspace/KnownWorkspaces.ts";
import {
  findWorktreeThreadIds,
  projectCommandsForLink,
  TaskFolders,
} from "../../workspace/TaskFolders.ts";
import { withWorkspaceLease } from "../../workspace/workspaceLease.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import {
  LOCAL_MAIN_BRANCHES,
  type ProjectRepository,
  ProjectRepositories,
} from "../projects/ProjectRepositories.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { OwnerNotices } from "../waiting/OwnerNotices.ts";
import { prepareCopy } from "./copySetup.ts";
import { isOwnCopy } from "./gitData.ts";
import { quoted } from "../tests/spelledOut.ts";

// A ticket's own copies of the repositories it needs, in its folder. They are worktrees of the
// main folders, which stay as they are: nothing here checks out, commits or writes there.

export class TicketCopiesError extends Schema.TaggedError<TicketCopiesError>()(
  "TicketCopiesError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface TicketCopy {
  readonly repository: ProjectRepository;
  readonly path: string;
}

export class TicketCopies extends Context.Service<
  TicketCopies,
  {
    /**
     * Gives the ticket its copy of a repository, on the ticket's branch. Asked again for one it
     * has, it adds only what that copy lacks. Every refusal comes before anything is made.
     */
    readonly add: (input: {
      readonly threadId: ThreadId;
      readonly repository: string;
      readonly branchName?: string | undefined;
    }) => Effect.Effect<
      {
        readonly path: string;
        readonly branch: string;
        readonly base: string;
        readonly notes: ReadonlyArray<string>;
      },
      TicketCopiesError
    >;
    /** The copies in the chat's ticket folder. `null` when the chat works in no ticket folder. */
    readonly list: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<TicketCopy> | null, TicketCopiesError>;
    /** The repositories `list` has copies of, and one whose copy is being made right now. */
    readonly names: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<string>, TicketCopiesError>;
    /**
     * Removes the folder an archived chat had to itself, a sub-session's worktree included, once its
     * work is safe: a sub-session's on the ticket's branch, a ticket's on the remote's main branch.
     * `reasons` says what keeps it; none when another chat works there or there is no such folder.
     * Branches always stay, and the folder's record too, so the chat can come back to it.
     */
    readonly tidy: (
      threadId: ThreadId,
    ) => Effect.Effect<
      { readonly removed: boolean; readonly reasons: ReadonlyArray<string> },
      TicketCopiesError
    >;
    /** Whether `worktree` is still the one made there, in a project with one repository. */
    readonly ownWorktree: (projectId: ProjectId, worktree: string) => Effect.Effect<boolean>;
    /** Archives a chat whose folder the caller tidies and reports: `tidyArchived` leaves it alone. */
    readonly archiving: <A, E>(
      threadId: ThreadId,
      archive: Effect.Effect<A, E>,
    ) => Effect.Effect<A, E>;
    /** Whether the chat was archived so. Asked once per archive. */
    readonly tidiedByCaller: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/harness/repositories/TicketCopies") {}

/** Runs git in `cwd`; a non-zero exit is an answer, not a failure. */
export type GitRun = (
  cwd: string,
  args: ReadonlyArray<string>,
  maxOutputBytes?: number,
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, GitCommandError>;

/**
 * Git for folders that agents work in: it runs no program that a folder's settings name to watch it
 * or to fetch what is missing.
 */
export const copyGit =
  (git: GitVcsDriver.GitVcsDriver["Service"], operation: string): GitRun =>
  (cwd, args, maxOutputBytes) =>
    git.execute({
      operation,
      cwd,
      args: [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...args],
      env: { GIT_NO_LAZY_FETCH: "1" },
      allowNonZeroExit: true,
      ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
    });

/** `git check-ref-format --branch`, without what it would read as an option or a reflog entry. */
export const isBranchName = Effect.fn("TicketCopies.isBranchName")(function* (
  run: GitRun,
  cwd: string,
  name: string,
) {
  if (name.startsWith("-") || name.includes("@{")) return false;
  return yield* run(cwd, ["check-ref-format", "--branch", name]).pipe(
    Effect.map((valid) => valid.exitCode === 0),
    Effect.orElseSucceed(() => false),
  );
});

/** The branch checked out in `cwd`; `null` when it cannot be read or HEAD is detached. */
export const checkedOutBranch = Effect.fn("TicketCopies.checkedOutBranch")(function* (
  run: GitRun,
  cwd: string | undefined,
) {
  if (cwd === undefined) return null;
  const head = yield* run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).pipe(Effect.option);
  if (head._tag === "None" || head.value.exitCode !== 0) return null;
  const branch = head.value.stdout.trim();
  return branch === "" || branch === "HEAD" ? null : branch;
});

/** Why a copy may not be removed. */
export type CopyHold =
  | { readonly kind: "strange" | "unread" | "changes" | "unknown" | "unsaved" }
  /** Ignored dotfiles, such as an `.env` of its own. */
  | { readonly kind: "files"; readonly names: ReadonlyArray<string> }
  /** What is unsaved in one is not asked: git stays in the copy. */
  | { readonly kind: "repositories"; readonly names: ReadonlyArray<string> };

/**
 * All that only a copy holds, unsaved commits first; it may go when there is nothing. Owner ruling:
 * build output such as node_modules and tool caches may go; any other ignored dotfile (.env, or a
 * file in a dot folder) may not, unless `shared`.
 */
export const copyHolds = Effect.fn("TicketCopies.copyHolds")(function* (input: {
  readonly run: GitRun;
  readonly copy: string;
  /** `isOwnCopy`. In any other folder git may run what its settings name, so it runs in none. */
  readonly own: Effect.Effect<boolean>;
  /** A commit or a full ref name; null when it is not known. */
  readonly savedIn: string | null;
  /** Whether an ignored dotfile only leads to a file that stays. */
  readonly shared?: (entry: string) => Effect.Effect<boolean>;
}): Effect.fn.Return<ReadonlyArray<CopyHold>> {
  if (!(yield* input.own)) return [{ kind: "strange" }];
  const git = (...args: ReadonlyArray<string>) => input.run(input.copy, args).pipe(Effect.option);
  // HEAD, not the recorded branch: the copy may be detached or on another branch by now.
  const saved =
    input.savedIn === null
      ? null
      : yield* git("merge-base", "--is-ancestor", "HEAD", input.savedIn).pipe(
          Effect.map((answer) => (Option.isSome(answer) ? answer.value.exitCode : null)),
        );
  const status = yield* git(...STATUS_IN_FULL);
  if (Option.isNone(status) || status.value.exitCode !== 0) {
    return [...(saved === 1 ? [{ kind: "unsaved" } as const] : []), { kind: "unread" }];
  }
  const index = yield* input
    .run(input.copy, ["ls-files", "--stage", "-z"], INDEX_BYTES)
    .pipe(Effect.option);
  if (Option.isNone(index) || index.value.exitCode !== 0) return [{ kind: "unread" }];
  // Inside a submodule that nobody checked out, git still answers for the copy itself.
  const nested = yield* Effect.filter(gitlinksIn(index.value.stdout), (link) =>
    input.run(`${input.copy}/${link}`, ["rev-parse", "--show-prefix"]).pipe(
      Effect.map(({ exitCode, stdout }) => exitCode !== 0 || stdout.trim() === ""),
      Effect.orElseSucceed(() => true),
    ),
  );
  /** Named as a whole by a rule, a folder is one entry, also when all in it may go. */
  const holdsNothing = Effect.fnUntraced(function* (entry: string) {
    if (!entry.endsWith("/") || entry.startsWith('"')) return false;
    const only = `:(literal)${entry}`;
    const listed = yield* git(
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "-z",
      "--",
      only,
    );
    return (
      Option.isSome(listed) &&
      listed.value.exitCode === 0 &&
      listed.value.stdout.split("\0").every((file) => file === "" || mayGo(file))
    );
  });
  const entries = status.value.stdout.split("\n").filter((line) => line.trim() !== "");
  const kept = yield* Effect.filter(
    entries
      .filter((line) => line.startsWith("!! "))
      .map((line) => ({ entry: line.slice(3), name: nameOf(line.slice(3)) }))
      .filter(({ name }) => DOT_NAME.test(name) && !mayGo(name)),
    ({ entry, name }) =>
      Effect.gen(function* () {
        if (yield* holdsNothing(entry)) return false;
        return input.shared === undefined || !(yield* input.shared(name));
      }),
  );
  return [
    ...(saved === null
      ? [{ kind: "unknown" } as const]
      : saved === 0
        ? []
        : [{ kind: "unsaved" } as const]),
    ...(entries.some((line) => !line.startsWith("!! ")) ? [{ kind: "changes" } as const] : []),
    ...(kept.length > 0 ? [{ kind: "files", names: kept.map(({ name }) => name) } as const] : []),
    ...(nested.length > 0 ? [{ kind: "repositories", names: nested } as const] : []),
  ];
});

const reasonOf = (
  name: string,
  hold: CopyHold,
  saved: { readonly unsaved: string; readonly comparedWith: string },
) => {
  switch (hold.kind) {
    case "strange":
      return `${name} is not the copy that was made here`;
    case "unread":
      return `${name} could not be read`;
    case "changes":
      return `${name} has changes that are not committed`;
    case "files":
      return `${name} has files only it holds: ${hold.names.join(", ")}`;
    case "repositories":
      return `${name} holds a repository of its own: ${hold.names.join(", ")}`;
    case "unknown":
      return `${name} could not be compared with ${saved.comparedWith}`;
    case "unsaved":
      return `${name} has ${saved.unsaved}`;
  }
};

/** Said to a chat of a project with several repositories that works in none of its ticket folders. */
export const mainFolderRefusal = (ticket: string | null) =>
  `This chat works in the project's main folder, so it can't have copies. Archive it and start ${ticket ?? "its ticket"} again.`;

/** macOS writes it into every folder the owner looks at; it holds nothing. */
const FINDER_FILE = ".DS_Store";
/** Written by running tests, checks and Claude Code itself, and written again by the next run. */
const TOOL_CACHES: ReadonlySet<string> = new Set([
  ".cc-writes",
  ".phpunit.result.cache",
  ".phpunit.cache",
  ".php-cs-fixer.cache",
  ".eslintcache",
  ".playwright-mcp",
]);
const mayGo = (entry: string) =>
  entry.split("/").some((name) => TOOL_CACHES.has(name)) || entry.split("/").at(-1) === FINDER_FILE;
/** A dotfile, or anything in a dot folder. */
const DOT_NAME = /(?:^|\/)\./u;
/** Of git's status: a name with a space or the like is in quotes, and a folder ends in a slash. */
const nameOf = (entry: string) => entry.replace(/^"(.*)"$/u, "$1").replace(/\/$/u, "");
/**
 * Untracked files show whatever the repository's own setting says, and ignored ones by name: git
 * otherwise folds a folder that holds nothing else into one line. A folder that a rule names, such
 * as node_modules, stays one line.
 */
const STATUS_IN_FULL = ["status", "--porcelain", "--untracked-files=normal", "--ignored=matching"];
/** The index of a large shop is listed whole. */
const INDEX_BYTES = 64 * 1024 * 1024;
/** Enough to know what a kept folder is about. */
const LISTED_FILES = 5;

const refuse = (detail: string) => new TicketCopiesError({ detail });
const failed = (cause: { readonly message: string }) =>
  new TicketCopiesError({ detail: cause.message, cause });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadManagementService;
  const projections = yield* ProjectionStoreV2;
  const taskFolders = yield* TaskFolders;
  const repositories = yield* ProjectRepositories;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gate = yield* HarnessGate;
  // One at a time per ticket folder: the first add settles the branch for all, and a chat archived
  // while it takes a repository in is tidied once that copy is complete.
  const folders = yield* KeyedLock.make<string>();

  const run = copyGit(git, "TicketCopies.git");
  const exists = (target: string) =>
    fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false));

  const ownCopy = (repositoryPath: string, worktreePath: string) =>
    isOwnCopy({ repositoryPath, worktreePath }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const shellOf = Effect.fn("TicketCopies.shellOf")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(failed));
    if (shell === null || shell.deletedAt !== null) {
      return yield* refuse("The app could not read this session.");
    }
    return shell;
  });
  const folderAt = Effect.fn("TicketCopies.folderAt")(function* (worktreePath: string | null) {
    if (worktreePath === null) return null;
    const folder = yield* taskFolders.find(worktreePath).pipe(Effect.mapError(failed));
    return folder === null || folder.projectIsWorktree ? null : folder;
  });
  const copiesIn = (folder: TaskFolder): ReadonlyArray<TicketCopy> =>
    folder.repositories.map((copy) => ({
      repository: {
        name: path.relative(folder.projectPath, copy.worktreePath),
        folder: copy.repositoryPath,
      },
      path: copy.worktreePath,
    }));

  /** Where the repository has `branch` checked out, its main folder included. */
  const openAt = Effect.fn("TicketCopies.openAt")(function* (folder: string, branch: string) {
    const listed = yield* run(folder, ["worktree", "list", "--porcelain", "-z"]).pipe(
      Effect.mapError(
        (cause) => new TicketCopiesError({ detail: "Its git worktrees could not be read.", cause }),
      ),
    );
    if (listed.exitCode !== 0) return yield* refuse("Its git worktrees could not be read.");
    for (const entry of listed.stdout.split("\0\0")) {
      const lines = entry.split("\0");
      if (!lines.includes(`branch refs/heads/${branch}`)) continue;
      return lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length) ?? null;
    }
    return null;
  });

  /** What the owner can do about it: an agent removes no worktree and switches no main folder. */
  const openElsewhere = Effect.fn("TicketCopies.openElsewhere")(function* (input: {
    readonly open: string;
    readonly branch: string;
    readonly repository: ProjectRepository;
    readonly folder: TaskFolder;
    /** Without a copy yet the ticket can still take another branch. */
    readonly first: boolean;
  }) {
    const { open, branch, repository } = input;
    const real = (target: string) =>
      fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => target));
    const at = yield* real(open);
    if (isWithinRoot(path, at, yield* real(input.folder.root))) {
      return yield* refuse(
        `An earlier attempt left an unfinished copy of ${repository.name} at ${open}. Ask the owner to remove it.`,
      );
    }
    const orElse = input.first ? ", or pass another branch_name." : ".";
    return yield* refuse(
      at === (yield* real(repository.folder))
        ? `The branch ${branch} of ${repository.name} is checked out in its main folder, ${open}. Ask the owner to switch that folder to another branch${orElse}`
        : `The branch ${branch} of ${repository.name} is open in ${open}. Ask the owner whether that copy can go${orElse}`,
    );
  });

  /** The copy `add` answers for, made unless the ticket has it. Under the folder's lock. */
  const take = Effect.fn("TicketCopies.take")(function* (input: {
    readonly threadId: ThreadId;
    readonly root: string;
    readonly repository: ProjectRepository;
    readonly branchName: string | undefined;
  }) {
    const { repository } = input;
    // Read again under the lock: another add may have settled the branch.
    const shell = yield* shellOf(input.threadId);
    const folder = yield* folderAt(shell.worktreePath);
    if (folder === null || folder.root !== input.root || shell.branch === null) {
      return yield* refuse("This chat's folder changed in the meantime. Try again.");
    }
    const copies = copiesIn(folder);
    const branch = input.branchName ?? shell.branch;
    if (branch !== shell.branch) {
      if (copies.length > 0) {
        return yield* refuse(
          `The copies of this ticket are on the branch ${shell.branch}, so branch_name can't be another one. Leave it out.`,
        );
      }
      if (!(yield* isBranchName(run, repository.folder, branch))) {
        return yield* refuse(`branch_name ${branch} is not a valid branch name.`);
      }
    }
    const known = copies.find((copy) => copy.repository.folder === repository.folder);
    const present = known !== undefined && (yield* exists(path.join(known.path, ".git")));
    if (present && !(yield* ownCopy(repository.folder, known.path))) {
      return yield* refuse(
        `What is at ${known.path} is not the copy that was made there, so nothing was added to it. Ask the owner to look at it.`,
      );
    }
    const asked = yield* Effect.all({
      start: repositories.start(repository),
      pushed: repositories.remoteBranch(repository, branch),
    }).pipe(Effect.mapError(failed), Effect.result);
    if (asked._tag === "Failure") {
      if (!present) return yield* asked.failure;
      // The copy is there and can be completed without GitHub.
      const base = yield* repositories.knownBase(repository).pipe(Effect.mapError(failed));
      return {
        path: known.path,
        branch,
        base: base ?? "unknown",
        notes: ["GitHub could not be reached, so newer commits there are not known."],
      };
    }
    const {
      start: { commit, base },
      pushed,
    } = asked.success;
    if (!present) {
      const mains = base.startsWith("origin/")
        ? [base.slice("origin/".length)]
        : LOCAL_MAIN_BRANCHES;
      if (mains.includes(branch)) {
        return yield* refuse(
          `branch_name ${branch} is the main branch of ${repository.name}. Leave it out, or pass another one.`,
        );
      }
      const open = yield* openAt(repository.folder, branch);
      if (open !== null) {
        return yield* openElsewhere({
          open,
          branch,
          repository,
          folder,
          first: copies.length === 0,
        });
      }
    }
    const says = (args: ReadonlyArray<string>) =>
      run(repository.folder, args).pipe(
        Effect.mapError(failed),
        Effect.map(({ exitCode }) => exitCode === 0),
      );
    const local = `refs/heads/${branch}`;
    const continued = yield* says(["rev-parse", "--verify", "--quiet", local]);
    const notes =
      continued && pushed !== null && !(yield* says(["merge-base", "--is-ancestor", pushed, local]))
        ? [`GitHub has commits on ${branch} that this copy does not have.`]
        : [];
    if (present) return { path: known.path, branch, base, notes };
    if (branch !== shell.branch) {
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(
            `harness:ticket-branch:${yield* random.uuidV4().pipe(Effect.orDie)}`,
          ),
          threadId: input.threadId,
          branch,
        })
        .pipe(Effect.mapError(failed));
    }
    const updated = yield* taskFolders
      .addRepository({
        threadId: input.threadId,
        repositoryPath: repository.folder,
        branch,
        // The ticket's work of another computer goes on; starting at the remote's ref tracks it.
        start: {
          refName: pushed === null ? commit : `refs/remotes/origin/${branch}`,
          baseRefName: base.startsWith("origin/") ? `refs/remotes/${base}` : base,
        },
      })
      .pipe(Effect.mapError(failed));
    const made = copiesIn(updated).find((copy) => copy.repository.folder === repository.folder);
    if (made === undefined) return yield* refuse(`The copy of ${repository.name} was not made.`);
    return { path: made.path, branch, base, notes };
  });

  const add: TicketCopies["Service"]["add"] = Effect.fn("TicketCopies.add")(function* (input) {
    const shell = yield* shellOf(input.threadId);
    if (!(yield* repositories.several(shell.projectId).pipe(Effect.mapError(failed)))) {
      yield* repositories
        .refuseNew(shell.projectId, input.repository)
        .pipe(Effect.mapError(failed));
      return yield* refuse(
        "This project has one repository, and this chat works in it. There is nothing to take in.",
      );
    }
    const folder = yield* folderAt(shell.worktreePath);
    if (folder === null) {
      return yield* refuse(mainFolderRefusal(ticketCodeOf(shell)));
    }
    const repository = yield* repositories
      .resolve(shell.projectId, input.repository)
      .pipe(Effect.mapError(failed));
    return yield* folders.withLock(
      folder.root,
      Effect.gen(function* () {
        const copy = yield* take({
          threadId: input.threadId,
          root: folder.root,
          repository,
          branchName: input.branchName,
        });
        const lacking = yield* prepareCopy({
          mainFolder: repository.folder,
          from: repository.folder,
          copy: copy.path,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(ProcessRunner.ProcessRunner, processes),
        );
        yield* gate.trustCopy(input.threadId, copy.path);
        return { ...copy, notes: [...copy.notes, ...lacking] };
      }),
    );
  });

  const list: TicketCopies["Service"]["list"] = Effect.fn("TicketCopies.list")(
    function* (threadId) {
      const copies = Effect.gen(function* () {
        const folder = yield* folderAt((yield* shellOf(threadId)).worktreePath);
        return folder === null ? null : { root: folder.root, copies: copiesIn(folder) };
      });
      const found = yield* copies;
      if (found === null) return null;
      // A copy being made counts once it is complete: a sub-session is prepared from it.
      return (yield* folders.withLock(found.root, copies))?.copies ?? null;
    },
  );

  const names: TicketCopies["Service"]["names"] = Effect.fn("TicketCopies.names")(
    function* (threadId) {
      const folder = yield* folderAt((yield* shellOf(threadId)).worktreePath);
      return folder === null ? [] : copiesIn(folder).map(({ repository }) => repository.name);
    },
  );

  /** Files of the folder's own beside its links and copies; Finder's are listed apart. */
  const ownFiles = Effect.fn("TicketCopies.ownFiles")(function* (folder: TaskFolder) {
    const files: Array<string> = [];
    const finder: Array<string> = [];
    const copies = new Set(folder.repositories.map((copy) => copy.worktreePath));
    const waiting = [folder.projectPath];
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
      for (const { name, type } of yield* fileSystem.readDirectoryEntries(next)) {
        const entry = path.join(next, name);
        if (copies.has(entry) || type === "SymbolicLink") continue;
        if (type === "Directory") waiting.push(entry);
        else if (name === FINDER_FILE) finder.push(entry);
        else files.push(path.relative(folder.projectPath, entry));
        if (files.length === LISTED_FILES) return { files, finder };
      }
    }
    return { files, finder };
  }, Effect.mapError(failed));

  const boundTo = Effect.fn("TicketCopies.boundTo")(function* (root: string) {
    const bindings = yield* projections.getThreadWorktreePaths().pipe(Effect.mapError(failed));
    const chats = yield* findWorktreeThreadIds(bindings, root).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    return chats.length > 0;
  });

  const stays = (reasons: ReadonlyArray<string>) => ({ removed: false, reasons });

  /** Under the folder's lock, so no copy is made meanwhile. */
  const tidyLocked = Effect.fn("TicketCopies.tidyLocked")(function* (threadId: ThreadId) {
    const shell = yield* shellOf(threadId);
    const folder = yield* folderAt(shell.worktreePath);
    if (folder === null || !(yield* exists(folder.projectPath))) return stays([]);
    if (yield* boundTo(folder.root)) return stays([]);
    const { parentThreadId } = shell.lineage;
    const parent =
      parentThreadId === null
        ? null
        : yield* threads.getThreadShell(parentThreadId).pipe(Effect.mapError(failed));
    const ticketFolder = yield* folderAt(parent?.worktreePath ?? null);
    const ownFolder = parentThreadId !== null && ticketFolder?.root !== folder.root;

    /** Where each copy's work has to be, by its main folder. Fetched before the lease is taken. */
    const saved = new Map<string, { readonly in: string | null; readonly unsaved: string }>();
    for (const { repository } of copiesIn(folder)) {
      if (ownFolder) {
        const branch = parent?.branch ?? null;
        saved.set(repository.folder, {
          in: branch === null ? null : `refs/heads/${branch}`,
          unsaved: `commits that are not on ${branch}`,
        });
        continue;
      }
      const start = yield* repositories.start(repository).pipe(Effect.option);
      const base = Option.isSome(start) ? start.value.base : "";
      saved.set(repository.folder, {
        in: Option.isSome(start) ? start.value.commit : null,
        unsaved: `commits that are not on ${base.replace(/^origin\//u, "GitHub's ")}`,
      });
    }
    const holdsOf = Effect.fnUntraced(function* (copy: TicketCopy) {
      const { name, folder: mainFolder } = copy.repository;
      const ticketCopy = ticketFolder?.repositories.find(
        (entry) => entry.repositoryPath === mainFolder,
      )?.worktreePath;
      const shared = (entry: string) => {
        const file = path.join(copy.path, entry);
        return fileSystem.readLink(file).pipe(
          Effect.map((link) => path.resolve(path.dirname(file), link)),
          Effect.map((target) =>
            [mainFolder, ...(ownFolder && ticketCopy !== undefined ? [ticketCopy] : [])].some(
              (root) => isWithinRoot(path, target, root),
            ),
          ),
          Effect.orElseSucceed(() => false),
        );
      };
      const savedIn = saved.get(mainFolder)!;
      const holds = yield* copyHolds({
        run,
        copy: copy.path,
        own: ownCopy(mainFolder, copy.path),
        savedIn: savedIn.in,
        shared,
      });
      const comparedWith = ownFolder ? "the ticket's branch" : "GitHub";
      return holds.map((hold) => reasonOf(name, hold, { ...savedIn, comparedWith }));
    });
    const present = yield* Effect.filter(copiesIn(folder), (copy) => exists(copy.path));

    return yield* withWorkspaceLease(
      path.resolve(folder.projectPath),
      Effect.gen(function* () {
        // Read again under the lease: a chat may have started in it while a fetch ran.
        if (yield* boundTo(folder.root)) return stays([]);
        const { files, finder } = yield* ownFiles(folder);
        const reasons = [
          ...(yield* Effect.forEach(present, holdsOf)).flat(),
          ...(files.length === 0 ? [] : [`it has files only it holds: ${files.join(", ")}`]),
        ];
        if (reasons.length > 0) return stays(reasons);
        yield* Effect.forEach(finder, (file) => fileSystem.remove(file, { force: true }), {
          discard: true,
        }).pipe(Effect.ignore({ log: true }));
        const { kept } = yield* taskFolders
          .remove({
            root: folder.root,
            force: false,
            forget: false,
            projectCommands: projectCommandsForLink(shell.linkOrigin),
            inspect: ({ worktreePath }) => {
              const copy = present.find((entry) => entry.path === worktreePath);
              return (
                copy === undefined ? Effect.succeed(["was made just now"]) : holdsOf(copy)
              ).pipe(Effect.map((keep) => ({ keep: keep.join("; ") || null, force: false })));
            },
          })
          .pipe(Effect.mapError(failed));
        return kept.length === 0
          ? { removed: true, reasons: [] }
          : stays(
              kept.map(({ path: at, reason }) => {
                const copy = present.find((entry) => entry.path === at)?.repository.name ?? "it";
                return reason.startsWith(`${copy} `) ? reason : `${copy} ${reason}`;
              }),
            );
      }),
    );
  });

  /** Where the work of a sub-session with this worktree has to be, and what is said when it is not. */
  const savedFor = Effect.fn("TicketCopies.savedFor")(function* (
    worktree: string,
    mainFolder: string,
    parent: { readonly worktreePath: string | null; readonly archivedAt: unknown } | null,
  ) {
    if (parent !== null && parent.archivedAt === null) {
      const at = parent.worktreePath ?? mainFolder;
      const isMain =
        (yield* fileSystem.realPath(at).pipe(Effect.orElseSucceed(() => null))) ===
        (yield* fileSystem.realPath(mainFolder).pipe(Effect.orElseSucceed(() => mainFolder)));
      const known = isMain || (yield* ownCopy(mainFolder, at));
      const branch = known ? yield* checkedOutBranch(run, at) : null;
      return {
        in: branch === null ? null : `refs/heads/${branch}`,
        unsaved: `commits that are not on ${branch}`,
      };
    }
    // With the coordinator gone the main folder may stand on another ticket's branch, and the chat
    // never knew its own for certain. Any branch but the sub-session's own has the work then.
    const own = yield* checkedOutBranch(run, worktree);
    const holding = yield* run(worktree, [
      "for-each-ref",
      "--contains",
      "HEAD",
      "--format=%(refname)",
      "refs/heads",
    ]).pipe(Effect.option);
    const other = Option.getOrUndefined(holding)
      ?.stdout.split("\n")
      .find((ref) => ref !== "" && ref !== `refs/heads/${own}`);
    return { in: other ?? "main-worktree/HEAD", unsaved: "commits that are on no other branch" };
  });

  /** The worktree of a sub-session in a project with one repository. */
  const tidyWorktree = Effect.fn("TicketCopies.tidyWorktree")(function* (
    worktree: string,
    projectId: ProjectId,
    parentThreadId: ThreadId,
  ) {
    const mainFolder = yield* repositories.mainFolder(projectId).pipe(Effect.mapError(failed));
    if (mainFolder === null) return stays([]);
    const real = (target: string) => fileSystem.realPath(target).pipe(Effect.mapError(failed));
    // It may work in the main folder itself, or in its coordinator's.
    if ((yield* real(mainFolder)) === (yield* real(worktree))) return stays([]);
    const parent = yield* threads.getThreadShell(parentThreadId).pipe(Effect.mapError(failed));
    if (parent?.worktreePath === worktree) return stays([]);
    return yield* withWorkspaceLease(
      path.resolve(worktree),
      Effect.gen(function* () {
        if (yield* boundTo(worktree)) return stays([]);
        const isOwn = yield* ownCopy(mainFolder, worktree);
        const saved = isOwn
          ? yield* savedFor(worktree, mainFolder, parent)
          : { in: null, unsaved: "" };
        const holds = yield* copyHolds({
          run,
          copy: worktree,
          own: ownCopy(mainFolder, worktree),
          savedIn: saved.in,
        });
        if (holds.length > 0) {
          const words = { ...saved, comparedWith: "the ticket's branch" };
          return stays(holds.map((hold) => reasonOf("it", hold, words)));
        }
        return yield* git.removeWorktree({ cwd: mainFolder, path: worktree, force: false }).pipe(
          Effect.as({ removed: true, reasons: [] }),
          Effect.orElseSucceed(() => stays(["git did not remove it"])),
        );
      }),
    );
  });

  const tidy: TicketCopies["Service"]["tidy"] = Effect.fn("TicketCopies.tidy")(
    function* (threadId) {
      const { worktreePath, lineage, projectId } = yield* shellOf(threadId);
      const folder = yield* folderAt(worktreePath);
      if (folder !== null) return yield* folders.withLock(folder.root, tidyLocked(threadId));
      return worktreePath === null ||
        lineage.parentThreadId === null ||
        lineage.relationshipToParent !== "subagent" ||
        !(yield* exists(worktreePath)) ||
        (yield* taskFolders.find(worktreePath).pipe(Effect.mapError(failed))) !== null
        ? stays([])
        : yield* tidyWorktree(worktreePath, projectId, lineage.parentThreadId);
    },
  );

  const byCaller = new Set<ThreadId>();
  const archiving: TicketCopies["Service"]["archiving"] = (threadId, archive) =>
    Effect.sync(() => byCaller.add(threadId)).pipe(
      Effect.andThen(archive),
      Effect.onError(() => Effect.sync(() => byCaller.delete(threadId))),
    );
  const tidiedByCaller = (threadId: ThreadId) => Effect.sync(() => byCaller.delete(threadId));

  const ownWorktree: TicketCopies["Service"]["ownWorktree"] = Effect.fn("TicketCopies.ownWorktree")(
    function* (projectId, worktree) {
      const mainFolder = yield* repositories.mainFolder(projectId);
      return mainFolder !== null && (yield* ownCopy(mainFolder, worktree));
    },
    Effect.orElseSucceed(() => false),
  );

  return TicketCopies.of({ add, list, names, tidy, ownWorktree, archiving, tidiedByCaller });
});

export const layer = Layer.effect(TicketCopies, make);

/**
 * After a chat went to the archive: its folder goes, or the owner reads why it stays. Not when
 * `archive_session` archived it, which tidies the folder itself and tells the coordinator.
 */
export const tidyArchived = Effect.fn("TicketCopies.tidyArchived")(function* (
  thread: Pick<OrchestrationV2AppThread, "id" | "worktreePath" | "lineage">,
) {
  const copies = yield* TicketCopies;
  if ((yield* copies.tidiedByCaller(thread.id)) || thread.worktreePath === null) return;
  const { parentThreadId, relationshipToParent } = thread.lineage;
  const threads = yield* ThreadManagementService;
  const parent = parentThreadId === null ? null : yield* threads.getThreadShell(parentThreadId);
  const ownFolder = parentThreadId !== null && parent?.worktreePath !== thread.worktreePath;
  // A fork's folder is the owner's own doing.
  if (ownFolder && relationshipToParent !== "subagent") return;
  const { removed, reasons } = yield* copies.tidy(thread.id);
  const notices = yield* OwnerNotices;
  const topic = `ticket-folder:${thread.worktreePath}`;
  if (removed) return yield* notices.withdraw(topic);
  if (reasons.length === 0) return;
  const shell = yield* threads.getThreadShell(thread.id);
  const codeOf = (chat: typeof shell) => (chat === null ? null : ticketCodeOf(chat));
  const ticket = codeOf(shell) ?? codeOf(parent) ?? "the ticket";
  const [title, whose] = ownFolder
    ? [`${ticket}: a sub-session's folder stays`, quoted(shell?.title ?? "")]
    : [`${ticket}: its folder stays`, ticket];
  yield* notices.put({
    topic,
    title,
    body: `The folder of ${whose} stays: ${reasons.join("; ")}.`,
    // A notice about a chat is over with the chat, and this one's is in the archive.
    threadId: null,
  });
});

/** Tidies behind the archive, which never waits for it. */
export const layerTidyArchived = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      engine.streamDomainEvents.pipe(
        Stream.mapEffect(
          (event) =>
            event.type !== "thread.archived"
              ? Effect.void
              : tidyArchived(event.payload).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Resolver: a ticket's folder was not tidied", { cause }),
                  ),
                ),
          { concurrency: 4, unordered: true },
        ),
        Stream.runDrain,
        Effect.catchCause((cause) => Effect.logError("Resolver archive watch stopped", cause)),
      ),
    );
  }),
);
