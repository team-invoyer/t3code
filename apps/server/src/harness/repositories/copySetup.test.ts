import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../../processRunner.ts";
import { layerTestGit, makeRepositories } from "../projects/repositories.testkit.ts";
import * as CopySetup from "./copySetup.ts";

const IGNORED = ".env\n/vendor\n/node_modules/\n";

/** A main folder with everything a copy is given, and a fresh worktree of it. */
const makeCopy = Effect.gen(function* () {
  const made = yield* makeRepositories;
  const { fileSystem, path, tmp, run, commit, local } = made;
  const main = yield* local("shop/api");
  yield* commit(main, ".gitignore", IGNORED);
  yield* commit(main, "composer.lock", "one\n");
  const write = Effect.fnUntraced(function* (folder: string, file: string, text: string) {
    yield* fileSystem.makeDirectory(path.dirname(path.join(folder, file)), { recursive: true });
    yield* fileSystem.writeFileString(path.join(folder, file), text);
  });
  yield* write(main, ".env", "KEY=main\n");
  yield* write(main, "vendor/autoload.php", "main vendor\n");
  yield* write(main, "node_modules/left-pad/index.js", "main module\n");
  const worktree = Effect.fnUntraced(function* (name: string) {
    const copy = path.join(tmp, "worktrees", name);
    yield* run(main, "worktree", "add", "-b", name, copy);
    return copy;
  });
  const read = (...at: ReadonlyArray<string>) => fileSystem.readFileString(path.join(...at));
  return { ...made, main, write, worktree, read };
});

const test = <A, E>(
  run: (
    made: Effect.Success<typeof makeCopy>,
  ) => Effect.Effect<A, E, ProcessRunner.ProcessRunner | FileSystem.FileSystem | Path.Path>,
  runner = ProcessRunner.layer,
) =>
  Effect.flatMap(makeCopy, run).pipe(
    Effect.provide(runner.pipe(Layer.provideMerge(layerTestGit))),
    Effect.scoped,
  );

/** `cp` that writes a part of the folder and then does `next`. */
const partialCopies = (next: Effect.Effect<void>) =>
  Layer.effect(
    ProcessRunner.ProcessRunner,
    Effect.map(ProcessRunner.ProcessRunner, (real) =>
      ProcessRunner.ProcessRunner.of({
        run: (input) =>
          input.command === "cp"
            ? real
                .run({
                  ...input,
                  command: "sh",
                  args: ["-c", 'mkdir -p "$0" && exit 1', input.args.at(-1)!],
                })
                .pipe(Effect.tap(() => next))
            : real.run(input),
      }),
    ),
  ).pipe(Layer.provide(ProcessRunner.layer));

describe("prepareCopy", () => {
  it.live("a linked .env leaves git status clean, and the folders are the copy's own", () =>
    test(({ fileSystem, path, main, run, worktree, read, write }) =>
      Effect.gen(function* () {
        const copy = yield* worktree("T-1");
        const before = yield* run(main, "status", "--porcelain", "--ignored", "--branch");
        const input = { mainFolder: main, from: main, copy };
        assert.deepStrictEqual(yield* CopySetup.prepareCopy(input), []);

        assert.strictEqual(
          yield* fileSystem.readLink(path.join(copy, ".env")),
          path.join(main, ".env"),
        );
        assert.strictEqual(yield* run(copy, "status", "--porcelain"), "");
        // npm and composer in the copy never reach the main folder's.
        yield* write(copy, "node_modules/left-pad/index.js", "changed\n");
        yield* write(copy, "vendor/autoload.php", "changed\n");
        assert.strictEqual(yield* read(main, "node_modules/left-pad/index.js"), "main module\n");
        assert.strictEqual(yield* read(main, "vendor/autoload.php"), "main vendor\n");
        assert.strictEqual(
          yield* run(main, "status", "--porcelain", "--ignored", "--branch"),
          before,
        );

        // A second time nothing the copy has is touched.
        yield* fileSystem.remove(path.join(copy, ".env"));
        yield* write(copy, ".env", "KEY=own\n");
        assert.deepStrictEqual(yield* CopySetup.prepareCopy(input), []);
        assert.strictEqual(yield* read(copy, ".env"), "KEY=own\n");
        assert.strictEqual(yield* read(copy, "vendor/autoload.php"), "changed\n");
      }),
    ),
  );

  it.live("npm's folder in a copy is not the main one, also when that one is a link", () =>
    test(({ fileSystem, path, tmp, main, worktree, read, write }) =>
      Effect.gen(function* () {
        const shared = path.join(tmp, "shared-modules");
        yield* fileSystem.rename(path.join(main, "node_modules"), shared);
        yield* fileSystem.symlink(shared, path.join(main, "node_modules"));
        const copy = yield* worktree("T-1");
        yield* CopySetup.prepareCopy({ mainFolder: main, from: main, copy });
        yield* write(copy, "node_modules/left-pad/index.js", "changed\n");
        assert.strictEqual(yield* read(shared, "left-pad/index.js"), "main module\n");
      }),
    ),
  );

  it.live("what git does not ignore, or the main folder lacks, is left out", () =>
    test(({ fileSystem, path, main, commit, worktree }) =>
      Effect.gen(function* () {
        yield* commit(main, ".gitignore", "/vendor\n");
        yield* fileSystem.remove(path.join(main, "vendor"), { recursive: true });
        const copy = yield* worktree("T-1");
        assert.deepStrictEqual(
          yield* CopySetup.prepareCopy({ mainFolder: main, from: main, copy }),
          [],
        );
        assert.deepStrictEqual((yield* fileSystem.readDirectory(copy)).toSorted(), [
          ".git",
          ".gitignore",
          "README.md",
          "composer.lock",
        ]);
      }),
    ),
  );

  it.live("vendor that may not fit is said", () =>
    test(({ main, commit, worktree }) =>
      Effect.gen(function* () {
        const copy = yield* worktree("T-1");
        // The main folder stands on another ticket's branch by now.
        yield* commit(main, "composer.lock", "two\n");
        const note =
          "vendor comes from the main folder, but composer.lock differs. Run composer install in the copy.";
        const input = { mainFolder: main, from: main, copy };
        assert.deepStrictEqual(yield* CopySetup.prepareCopy(input), [note]);
        // A sub-session's comes from the ticket's copy, and the note does not claim otherwise.
        const unit = yield* worktree("unit");
        yield* commit(unit, "composer.lock", "three\n");
        assert.deepStrictEqual(
          yield* CopySetup.prepareCopy({ mainFolder: main, from: copy, copy: unit }),
          ["vendor was copied, but composer.lock differs. Run composer install in the copy."],
        );
        // Nothing was cloned this time, so there is nothing to say about it.
        assert.deepStrictEqual(yield* CopySetup.prepareCopy(input), []);
      }),
    ),
  );

  it.live("a folder that can't be copied is a note, with nothing half made left behind", () =>
    test(
      ({ fileSystem, path, main, worktree }) =>
        Effect.gen(function* () {
          const copy = yield* worktree("T-1");
          assert.deepStrictEqual(
            yield* CopySetup.prepareCopy({ mainFolder: main, from: main, copy }),
            [
              "vendor could not be copied. Run composer install in the copy.",
              "node_modules could not be copied. Run npm install in the copy.",
            ],
          );
          assert.isFalse(yield* fileSystem.exists(path.join(copy, "vendor")));
          assert.isTrue(yield* fileSystem.exists(path.join(copy, ".env")));
        }),
      partialCopies(Effect.void),
    ),
  );

  it.effect("a folder that takes too long is a note, with nothing half made left behind", () =>
    Effect.gen(function* () {
      const copying = yield* Queue.unbounded<void>();
      yield* test(
        ({ fileSystem, path, main, worktree }) =>
          Effect.gen(function* () {
            const copy = yield* worktree("T-1");
            const notes = yield* CopySetup.prepareCopy({ mainFolder: main, from: main, copy }).pipe(
              Effect.forkChild,
            );
            yield* Queue.takeN(copying, 2);
            assert.isTrue(yield* fileSystem.exists(path.join(copy, "vendor")));
            yield* TestClock.adjust("60 seconds");
            assert.deepStrictEqual(yield* Fiber.join(notes), [
              "vendor took too long to copy. Run composer install in the copy.",
              "node_modules took too long to copy. Run npm install in the copy.",
            ]);
            assert.isFalse(yield* fileSystem.exists(path.join(copy, "vendor")));
            assert.isFalse(yield* fileSystem.exists(path.join(copy, "node_modules")));
          }),
        partialCopies(Queue.offer(copying, undefined).pipe(Effect.andThen(Effect.never))),
      );
    }),
  );
});

describe("a sub-session's copies", () => {
  const folder = (
    root: string,
    projectRoot: string,
    repositoryPath: string,
    worktreePath: string,
  ): TaskFolder => ({
    root,
    projectId: ProjectId.make("project-1"),
    projectRoot,
    anchor: projectRoot,
    projectPath: root,
    projectIsWorktree: false,
    repositories: [{ repositoryPath, worktreePath, name: "api" }],
  });

  it.live("are prepared from the ticket's copy, with the main folder's .env", () =>
    test(({ fileSystem, path, tmp, main, worktree, read, write }) =>
      Effect.gen(function* () {
        const shop = path.join(tmp, "shop");
        const ticket = yield* worktree("T-1");
        yield* write(ticket, "vendor/autoload.php", "ticket vendor\n");
        const unit = yield* worktree("unit");
        const alone = yield* worktree("alone");
        const setUp = yield* CopySetup.CopySetup;
        const ticketFolder = folder(path.join(tmp, "T-1"), shop, main, ticket);
        yield* setUp({
          taskFolder: folder(path.join(tmp, "unit"), shop, main, unit),
          parentFolder: ticketFolder,
        });
        assert.strictEqual(yield* read(unit, "vendor/autoload.php"), "ticket vendor\n");
        assert.strictEqual(
          yield* fileSystem.readLink(path.join(unit, ".env")),
          path.join(main, ".env"),
        );
        // What the ticket's copy has none of is not fetched from elsewhere.
        assert.isFalse(yield* fileSystem.exists(path.join(unit, "node_modules")));

        // A worktree T3 makes for any other chat stays as T3 makes it.
        yield* setUp({
          taskFolder: folder(path.join(tmp, "alone"), shop, main, alone),
          parentFolder: null,
        });
        assert.isFalse(yield* fileSystem.exists(path.join(alone, ".env")));
      }).pipe(Effect.provide(CopySetup.layer)),
    ),
  );
});
