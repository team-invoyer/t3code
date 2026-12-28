import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Where git keeps what it writes for a copy. */
export interface CopyGitData {
  /** The main repository's `.git`, which all its copies share. */
  readonly common: string;
  /** The copy's own folder in it, with its index and HEAD. */
  readonly worktree: string;
}

/**
 * Read from the main repository, which no agent writes: the copy's own `.git` file is the agent's,
 * and could name any folder. `null` when the main repository knows no such copy.
 */
export const copyGitData = Effect.fn("HarnessRepositories.copyGitData")(function* (
  copy: Pick<TaskFolder["repositories"][number], "repositoryPath" | "worktreePath">,
): Effect.fn.Return<CopyGitData | null, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => null));
  const common = yield* real(path.join(copy.repositoryPath, ".git"));
  const at = yield* real(copy.worktreePath);
  if (common === null || at === null) return null;
  const worktrees = path.join(common, "worktrees");
  const names = yield* fileSystem
    .readDirectory(worktrees)
    .pipe(Effect.orElseSucceed(() => [] as Array<string>));
  for (const name of names) {
    const worktree = path.join(worktrees, name);
    const registered = yield* fileSystem
      .readFileString(path.join(worktree, "gitdir"))
      .pipe(Effect.orElseSucceed(() => ""));
    if (registered === "" || (yield* real(path.dirname(registered.trim()))) !== at) continue;
    // Not one that leads out of the repository by now.
    return (yield* real(worktree)) === worktree ? { common, worktree } : null;
  }
  return null;
});
