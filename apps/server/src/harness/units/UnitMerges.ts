import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../../processRunner.ts";
import { isBaseBranch, REMOTE_HEADS } from "../../vcs/baseBranches.ts";
import { WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../../vcs/VcsProcess.ts";

// Read-only git questions about a unit's branch in its ticket folder. Nothing here changes a
// branch: deleting one is asked in the ticket's chat.

const SAFE_BRANCH = /^(?!-)[\w./-]+$/u;
/** Entries of a branch's reflog that put it on a commit somebody else made. */
const MOVED_ONLY = /^(?:branch|reset): |: Fast-forward$/u;

export class UnitMerges extends Context.Service<
  UnitMerges,
  {
    /**
     * True when `branch` had commits of its own, is not the folder's checked-out branch, and HEAD
     * contains it.
     */
    readonly merged: (folder: string, branch: string) => Effect.Effect<boolean>;
    /**
     * Whether the owner may be told that `branch` can be deleted. Never one that others build on: a
     * sub-session in a shared folder has whatever is checked out there as its branch.
     */
    readonly canGo: (folder: string, branch: string) => Effect.Effect<boolean>;
  }
>()("t3/harness/units/UnitMerges") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const git = (folder: string, args: ReadonlyArray<string>) =>
    runner
      .run({
        command: "git",
        args: [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, "-C", folder, ...args],
        // A ticket's folder is an agent's: git starts nothing there to fetch what is missing.
        env: { GIT_NO_LAZY_FETCH: "1" },
        timeout: "5 seconds",
        maxOutputBytes: 64 * 1024,
      })
      .pipe(Effect.option);

  return UnitMerges.of({
    canGo: Effect.fn("UnitMerges.canGo")(function* (folder, branch) {
      const heads = yield* git(folder, ["for-each-ref", "--format=%(symref)", REMOTE_HEADS]);
      // The project's own folder comes first, whichever of its copies is asked.
      const worktrees = yield* git(folder, ["worktree", "list", "--porcelain"]);
      if (heads._tag === "None" || heads.value.code !== 0) return false;
      if (worktrees._tag === "None" || worktrees.value.code !== 0) return false;
      const [own = ""] = worktrees.value.stdout.split("\n\n");
      return (
        !isBaseBranch(branch, heads.value.stdout) &&
        !own.split("\n").includes(`branch refs/heads/${branch}`)
      );
    }),
    merged: Effect.fn("UnitMerges.merged")(function* (folder, branch) {
      if (!SAFE_BRANCH.test(branch)) return false;
      const head = yield* git(folder, ["symbolic-ref", "--short", "-q", "HEAD"]);
      if (head._tag === "None" || head.value.stdout.trim() === branch) return false;
      const ancestor = yield* git(folder, [
        "merge-base",
        "--is-ancestor",
        `refs/heads/${branch}`,
        "HEAD",
      ]);
      if (ancestor._tag === "None" || ancestor.value.code !== 0 || ancestor.value.timedOut) {
        return false;
      }
      // One that never had a commit of its own is in HEAD from the start.
      const history = yield* git(folder, [
        "reflog",
        "show",
        "--format=%gs",
        `refs/heads/${branch}`,
        "--",
      ]);
      return (
        history._tag === "Some" &&
        history.value.code === 0 &&
        history.value.stdout.split("\n").some((entry) => entry !== "" && !MOVED_ONLY.test(entry))
      );
    }),
  });
});

export const layer = Layer.effect(UnitMerges, make).pipe(Layer.provide(ProcessRunner.layer));
