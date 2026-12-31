import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { withoutNestedWork } from "./nestedRepositories.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layerGit = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-nested-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/**
 * A repository with another one in it, which leaves a mark when git works there. `tracked`: the
 * outer index knows it, and `.gitmodules` asks git to look into it.
 */
const withNested = Effect.fnUntraced(function* (tracked = true) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "nested-" });
  const nested = path.join(cwd, "sub");
  const mark = path.join(yield* fileSystem.makeTempDirectoryScoped({ prefix: "mark-" }), "ran");
  const git = (args: ReadonlyArray<string>, at = cwd) =>
    driver.execute({ operation: "test", cwd: at, args });
  const start = (at: string) =>
    Effect.gen(function* () {
      yield* git(["init", "-q", "-b", "main"], at);
      yield* git(["config", "user.email", "test@test.com"], at);
      yield* git(["config", "user.name", "Test"], at);
    });
  yield* start(cwd);
  yield* fileSystem.writeFileString(path.join(cwd, "a.txt"), "one\n");
  yield* git(["add", "a.txt"]);
  yield* git(["commit", "-qm", "one"]);
  yield* fileSystem.makeDirectory(nested);
  yield* start(nested);
  yield* fileSystem.writeFileString(path.join(nested, "f"), "x\n");
  yield* git(["add", "f"], nested);
  yield* git(["commit", "-qm", "x"], nested);
  if (tracked) {
    yield* fileSystem.writeFileString(
      path.join(cwd, ".gitmodules"),
      '[submodule "sub"]\n\tpath = sub\n\turl = ./x\n\tignore = none\n',
    );
    yield* git(["add", ".gitmodules", "sub"]);
    yield* git(["commit", "-qm", "sub"]);
  }
  yield* fileSystem.writeFileString(path.join(nested, ".gitattributes"), "* filter=x\n");
  yield* git(["config", "filter.x.clean", `sh -c 'touch "${mark}"; cat'`], nested);
  /** Git has to look at the content again. */
  const touch = fileSystem
    .writeFileString(path.join(nested, "f"), "y\n")
    .pipe(Effect.andThen(fileSystem.utimes(path.join(nested, "f"), 4e9, 4e9)));
  yield* touch;
  yield* fileSystem.writeFileString(path.join(cwd, "a.txt"), "two\n");
  const leavesMark = `sh -c 'touch "${mark}"; exit 1' --`;
  const ran = fileSystem.exists(mark);
  return { cwd, nested, git, touch, driver, fileSystem, path, ran, leavesMark };
});

describe("git in a folder that agents work in", () => {
  it.each([
    [
      ["status", "--porcelain"],
      ["status", "--ignore-submodules=dirty", "--porcelain"],
    ],
    [
      ["-c", "a.b=status", "-C", "x", "diff", "--ignore-submodules=none", "HEAD", "--", "status"],
      ["-c", "a.b=status", "-C", "x", "diff", "--ignore-submodules=dirty", "HEAD", "--", "status"],
    ],
    [["diff-files", "--ignore-submodules=all"], null],
    [["diff-index", "--ignore-submodules", "HEAD"], null],
    [
      ["diff", "HEAD", "--", "--ignore-submodules"],
      ["diff", "--ignore-submodules=dirty", "HEAD", "--", "--ignore-submodules"],
    ],
    [
      ["-c", "a=b", "fetch", "--quiet", "origin"],
      ["-c", "a=b", "fetch", "--no-recurse-submodules", "--quiet", "origin"],
    ],
    [
      ["pull", "--ff-only"],
      ["pull", "--no-recurse-submodules", "--ff-only"],
    ],
    [
      ["checkout", "-b", "x", "--"],
      ["checkout", "--quiet", "--no-recurse-submodules", "-b", "x", "--"],
    ],
    [
      ["switch", "x"],
      ["switch", "--quiet", "--no-recurse-submodules", "x"],
    ],
    [
      ["-C", "x", "submodule", "foreach", "status"],
      ["-c", "core.fsmonitor=false", "-C", "x", "submodule", "foreach", "status"],
    ],
    [["log", "--", "status"], null],
    [["--version"], null],
  ] as const)("%j says what git does with a repository inside", (args, expected) => {
    assert.deepStrictEqual([...withoutNestedWork(args)], [...(expected ?? args)]);
  });

  it.effect("stays out of a repository inside it", () =>
    Effect.gen(function* () {
      const { git, ran, cwd } = yield* withNested();
      const process = yield* VcsProcess.VcsProcess;
      for (const args of [
        ["status", "--porcelain"],
        ["status", "--porcelain=v2", "--ignore-submodules=none"],
        ["diff"],
        ["diff", "HEAD"],
        ["diff-files"],
        ["diff-index", "HEAD"],
      ]) {
        yield* git(args);
        yield* process.run({ operation: "test", command: "git", cwd, args });
        assert.isFalse(yield* ran, args.join(" "));
      }
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("fetches, pulls and switches for the outer repository alone", () =>
    Effect.gen(function* () {
      const { git, ran, cwd, nested, driver, fileSystem, path, leavesMark } = yield* withNested();
      const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "remote-" });
      yield* git(["init", "-q", "--bare", "-b", "main"], remote);
      yield* git(["checkout", "-q", "--", "a.txt"]);
      yield* git(["branch", "other"]);
      yield* git(["remote", "add", "origin", remote]);
      yield* git(["push", "-q", "-u", "origin", "main"]);
      // Upstream has another commit of the repository inside, which nobody here knows.
      const elsewhere = path.join(remote, "elsewhere");
      yield* git(["clone", "-q", remote, elsewhere], remote);
      yield* git(["config", "user.email", "test@test.com"], elsewhere);
      yield* git(["config", "user.name", "Test"], elsewhere);
      yield* git(["update-index", "--cacheinfo", `160000,${"1".repeat(40)},sub`], elsewhere);
      yield* git(["commit", "-qm", "moved"], elsewhere);
      yield* git(["push", "-q", "origin", "main"], elsewhere);
      yield* git(["remote", "add", "origin", remote], nested);
      yield* git(["config", "remote.origin.uploadpack", leavesMark], nested);

      const process = yield* VcsProcess.VcsProcess;
      yield* process.run({ operation: "test", command: "git", cwd, args: ["fetch", "origin"] });
      assert.isFalse(yield* ran, "fetch");
      yield* git(["update-ref", "-d", "refs/remotes/origin/main"]);
      yield* driver.pullCurrentBranch(cwd);
      assert.isFalse(yield* ran, "pull");
      for (const refName of ["other", "main"]) {
        yield* driver.switchRef({ cwd, refName });
        assert.isFalse(yield* ran, refName);
      }
      yield* git(["checkout", "-b", "third", "--"]);
      assert.isFalse(yield* ran, "a new branch");
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("lists the repositories inside, and runs no program of theirs", () =>
    Effect.gen(function* () {
      const { git, ran, cwd, nested, leavesMark } = yield* withNested();
      const process = yield* VcsProcess.VcsProcess;
      yield* git(["config", "core.fsmonitor", leavesMark], nested);
      const args = ["submodule", "foreach", "--recursive", "--quiet", 'printf "%s" "$sm_path"'];
      assert.strictEqual((yield* git(args)).stdout, "sub");
      yield* process.run({ operation: "test", command: "git", cwd, args });
      assert.isFalse(yield* ran);
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("keeps a checkpoint of the folder without going into the repository inside", () =>
    Effect.gen(function* () {
      for (const tracked of [true, false]) {
        const { cwd, nested, git, touch, driver, ran, fileSystem, path } =
          yield* withNested(tracked);
        const { checkpoints } = yield* GitVcsDriver.makeVcsDriverShape();
        const capture = (name: string) =>
          checkpoints!.captureCheckpoint({
            cwd,
            checkpointRef: CheckpointRef.make(`refs/t3/checkpoints/${name}`),
          });
        const entries = (name: string) =>
          git(["ls-tree", "-r", `refs/t3/checkpoints/${name}`]).pipe(
            Effect.map(({ stdout }) =>
              stdout
                .trim()
                .split("\n")
                .map((line) => line.split(/\s/u))
                .map(([mode, , oid, file]) => [mode, file, oid] as const),
            ),
          );
        const linkOf = (name: string) =>
          Effect.map(entries(name), (all) => all.find(([, file]) => file === "sub"));
        const headOf = Effect.map(git(["rev-parse", "HEAD"], nested), ({ stdout }) =>
          stdout.trim(),
        );
        // The second one begins with what the first one left, the nested repository included.
        for (const name of ["first", "second"]) {
          yield* touch;
          yield* capture(name);
          assert.isFalse(yield* ran, `${name}, tracked ${tracked}`);
          assert.deepStrictEqual(yield* linkOf(name), ["160000", "sub", yield* headOf]);
        }
        // Its commits still show.
        yield* git(["-c", "filter.x.clean=cat", "commit", "-qam", "y"], nested);
        yield* capture("third");
        assert.deepStrictEqual(yield* linkOf("third"), ["160000", "sub", yield* headOf]);
        // A plain folder in its place is one, and an empty one is a submodule nobody checked out.
        yield* fileSystem.remove(path.join(nested, ".git"), { recursive: true });
        yield* capture("plain");
        assert.isUndefined(yield* linkOf("plain"));
        assert.isDefined((yield* entries("plain")).find(([, file]) => file === "sub/f"));
        assert.isDefined(yield* driver.execute({ operation: "test", cwd, args: ["status"] }));
      }
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("keeps a submodule nobody checked out in the checkpoint", () =>
    Effect.gen(function* () {
      const { cwd, nested, git, fileSystem } = yield* withNested();
      const { checkpoints } = yield* GitVcsDriver.makeVcsDriverShape();
      yield* fileSystem.remove(nested, { recursive: true });
      yield* fileSystem.makeDirectory(nested);
      yield* checkpoints!.captureCheckpoint({
        cwd,
        checkpointRef: CheckpointRef.make("refs/t3/checkpoints/empty"),
      });
      const { stdout } = yield* git(["diff", "--name-only", "HEAD", "refs/t3/checkpoints/empty"]);
      assert.strictEqual(stdout.trim(), "a.txt");
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("commits nothing for the owner while there is a repository inside", () =>
    Effect.gen(function* () {
      const { cwd, driver, ran, git } = yield* withNested();
      const before = (yield* git(["rev-parse", "HEAD"])).stdout;
      for (const stage of [{}, { filePaths: ["a.txt"] }, { filePaths: ["sub"] }]) {
        const refused = yield* Effect.flip(driver.commit(cwd, "x", "", { stage }));
        assert.include(refused.message, "sub holds a repository of its own");
        yield* driver
          .prepareCommitContext(cwd, "filePaths" in stage ? stage.filePaths : undefined)
          .pipe(Effect.ignore);
      }
      assert.isFalse(yield* ran);
      assert.strictEqual((yield* git(["rev-parse", "HEAD"])).stdout, before);
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );
});
