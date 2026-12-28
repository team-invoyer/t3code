import {
  CommandId,
  type GitCommandError,
  type TaskFolder,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { TaskFolders } from "../../workspace/TaskFolders.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { type ProjectRepository, ProjectRepositories } from "../projects/ProjectRepositories.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { prepareCopy } from "./copySetup.ts";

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
  }
>()("t3/harness/repositories/TicketCopies") {}

/** Tells the gate that a copy belongs to a chat, so a push from it is judged by the copy. */
export class CopyTrust extends Context.Reference<
  (threadId: string, copy: string) => Effect.Effect<void>
>("t3/harness/repositories/TicketCopies/CopyTrust", { defaultValue: () => () => Effect.void }) {}

/** Runs git in `cwd`; a non-zero exit is an answer, not a failure. */
export type GitRun = (
  cwd: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, GitCommandError>;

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

/** Said to a chat of a project with several repositories that works in none of its ticket folders. */
export const mainFolderRefusal = (ticket: string | null) =>
  `This chat works in the project's main folder, so it can't have copies. Archive it and start ${ticket ?? "its ticket"} again.`;

const refuse = (detail: string) => new TicketCopiesError({ detail });
const failed = (cause: { readonly message: string }) =>
  new TicketCopiesError({ detail: cause.message, cause });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadManagementService;
  const taskFolders = yield* TaskFolders;
  const repositories = yield* ProjectRepositories;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const trustCopy = yield* CopyTrust;
  // One add at a time per ticket folder: the first one settles the branch for all.
  const adding = yield* KeyedLock.make<string>();

  const run: GitRun = (cwd, args) =>
    git.execute({ operation: "TicketCopies.git", cwd, args, allowNonZeroExit: true });
  const exists = (target: string) =>
    fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false));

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
    if (!present) {
      const open = yield* openAt(repository.folder, branch);
      if (open !== null) {
        return yield* refuse(
          `The branch ${branch} of ${repository.name} is open in ${open}. Finish or remove that copy first, or pass another branch_name.`,
        );
      }
    }
    const { commit, base } = yield* repositories.start(repository).pipe(Effect.mapError(failed));
    if (present) return { path: known.path, branch, base };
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
        start: {
          refName: commit,
          baseRefName: base.startsWith("origin/") ? `refs/remotes/${base}` : base,
        },
      })
      .pipe(Effect.mapError(failed));
    const made = copiesIn(updated).find((copy) => copy.repository.folder === repository.folder);
    if (made === undefined) return yield* refuse(`The copy of ${repository.name} was not made.`);
    return { path: made.path, branch, base };
  });

  const add: TicketCopies["Service"]["add"] = Effect.fn("TicketCopies.add")(function* (input) {
    const shell = yield* shellOf(input.threadId);
    if (!(yield* repositories.several(shell.projectId).pipe(Effect.mapError(failed)))) {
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
    const copy = yield* adding.withLock(
      folder.root,
      take({
        threadId: input.threadId,
        root: folder.root,
        repository,
        branchName: input.branchName,
      }),
    );
    const notes = yield* prepareCopy({
      mainFolder: repository.folder,
      from: repository.folder,
      copy: copy.path,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ProcessRunner.ProcessRunner, processes),
    );
    yield* trustCopy(input.threadId, copy.path);
    return { ...copy, notes };
  });

  const list: TicketCopies["Service"]["list"] = Effect.fn("TicketCopies.list")(
    function* (threadId) {
      const folder = yield* folderAt((yield* shellOf(threadId)).worktreePath);
      return folder === null ? null : copiesIn(folder);
    },
  );

  return TicketCopies.of({ add, list });
});

export const layer = Layer.effect(TicketCopies, make);
