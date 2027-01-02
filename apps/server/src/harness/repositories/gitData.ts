import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { plainText } from "./plainFile.ts";

/** More than these files need: what is longer is not git's. */
const SMALL_BYTES = 4096;

/** Where git keeps what it writes for a copy. */
export interface CopyGitData {
  /** The main repository's `.git`, which all its copies share. */
  readonly common: string;
  /** The copy's own folder in it, with its index and HEAD. */
  readonly worktree: string;
  /** The copy itself. */
  readonly copy: string;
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
    const registered = yield* plainText(path.join(worktree, "gitdir"), SMALL_BYTES);
    if (!registered || (yield* real(path.dirname(registered.trim()))) !== at) continue;
    // Not one that leads out of the repository by now.
    return (yield* real(worktree)) === worktree ? { common, worktree, copy: at } : null;
  }
  return null;
});

/** What git itself keeps for one worktree: its sparse checkout. */
const SPARSE_LINE =
  /^(?:\[(?:core|index)\]|(?:sparseCheckout|sparseCheckoutCone|sparse) ?= ?\w+)?$/iu;
const sparseOnly = (settings: string) =>
  settings.split("\n").every((line) => SPARSE_LINE.test(line.trim()));

/**
 * Whether git in `worktreePath` works on the worktree that its main repository made at this very
 * place. The folder, its `.git` file and the folder that names are the agent's: with another one
 * there git takes its settings, and so the programs it runs, from wherever the agent said.
 */
export const isOwnCopy = Effect.fn("HarnessRepositories.isOwnCopy")(function* (
  copy: Pick<TaskFolder["repositories"][number], "repositoryPath" | "worktreePath">,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = (target: string | null) =>
    target === null
      ? Effect.succeed(null)
      : fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => null));
  const text = (folder: string, name: string) => plainText(path.join(folder, name), SMALL_BYTES);
  /** Where one of git's small files leads. */
  const named = (folder: string, name: string) =>
    text(folder, name).pipe(
      Effect.map((said) =>
        said === null ? null : path.resolve(folder, said.trim().replace(/^gitdir: /u, "")),
      ),
    );
  const common = yield* real(path.join(copy.repositoryPath, ".git"));
  const own = yield* real(yield* named(copy.worktreePath, ".git"));
  if (common === null || own === null || path.dirname(own) !== path.join(common, "worktrees")) {
    return false;
  }
  if ((yield* real(yield* named(own, "commondir"))) !== common) return false;
  const settings = yield* text(own, "config.worktree");
  if (
    settings === null ||
    (!sparseOnly(settings) && settings !== (yield* text(common, "config.worktree")))
  ) {
    return false;
  }
  const file = yield* named(own, "gitdir");
  if (file === null) return false;
  // The owner may reach all copies through a link, so only what stands above their common end is resolved.
  let made = path.dirname(file);
  let asked = path.resolve(copy.worktreePath);
  while (path.basename(made) !== "" && path.basename(made) === path.basename(asked)) {
    made = path.dirname(made);
    asked = path.dirname(asked);
  }
  return (yield* real(made)) === (yield* real(asked));
});
