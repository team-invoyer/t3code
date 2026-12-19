import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../../processRunner.ts";

// Read-only git questions about a unit's branch in its ticket folder. Nothing here changes a
// branch: deleting one is asked in the ticket's chat.

const SAFE_BRANCH = /^(?!-)[\w./-]+$/u;

export class UnitMerges extends Context.Service<
  UnitMerges,
  {
    /** True when `branch` exists, is not the folder's checked-out branch, and HEAD contains it. */
    readonly merged: (folder: string, branch: string) => Effect.Effect<boolean>;
  }
>()("t3/harness/units/UnitMerges") {}

export const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const git = (folder: string, args: ReadonlyArray<string>) =>
    runner
      .run({
        command: "git",
        args: ["-C", folder, ...args],
        timeout: "5 seconds",
        maxOutputBytes: 64 * 1024,
      })
      .pipe(Effect.option);

  return UnitMerges.of({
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
      return ancestor._tag === "Some" && ancestor.value.code === 0 && !ancestor.value.timedOut;
    }),
  });
});

export const layer = Layer.effect(UnitMerges, make).pipe(Layer.provide(ProcessRunner.layer));
