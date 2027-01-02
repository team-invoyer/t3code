import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";

/** Real Git over throwaway repositories in a temporary folder. */
export const layerTestGit = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "resolver-repositories-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** Throwaway repositories, each with a second local repository as its `origin`. */
export const makeRepositories = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "resolver-repositories-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "repositories-test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const identify = Effect.fnUntraced(function* (folder: string) {
    yield* run(folder, "config", "user.email", "repositories@example.test");
    yield* run(folder, "config", "user.name", "Repositories");
  });
  /** Commits `file` and answers the commit. */
  const commit = Effect.fnUntraced(function* (folder: string, file: string, text = `${file}\n`) {
    const target = path.join(folder, file);
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
    yield* fileSystem.writeFileString(target, text);
    yield* run(folder, "add", "--", file);
    yield* run(folder, "commit", "-m", file);
    return yield* run(folder, "rev-parse", "HEAD");
  });
  /** A repository without a remote, on `branch`. */
  const local = Effect.fnUntraced(function* (relative: string, branch = "main") {
    const folder = path.join(tmp, relative);
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* run(folder, "init", "-b", branch);
    yield* identify(folder);
    yield* commit(folder, "README.md");
    return folder;
  });
  const originOf = (relative: string) =>
    path.join(tmp, "origins", `${path.basename(relative)}.git`);
  const publisherOf = (relative: string) => path.join(tmp, "publishers", path.basename(relative));
  /** A clone of a repository that has one commit on `branch`, its main branch. */
  const cloned = Effect.fnUntraced(function* (relative: string, branch = "main") {
    const publisher = yield* local(path.join("publishers", path.basename(relative)), branch);
    yield* fileSystem.makeDirectory(path.join(tmp, "origins"), { recursive: true });
    yield* run(tmp, "clone", "--bare", publisher, originOf(relative));
    yield* run(publisher, "remote", "add", "origin", originOf(relative));
    const folder = path.join(tmp, relative);
    yield* fileSystem.makeDirectory(path.dirname(folder), { recursive: true });
    yield* run(tmp, "clone", originOf(relative), folder);
    yield* identify(folder);
    return folder;
  });
  /** Someone else's commit reaches the remote's `branch`; the clone has not fetched it. */
  const publish = Effect.fnUntraced(function* (
    relative: string,
    file: string,
    branch = "main",
    text?: string,
  ) {
    const publisher = publisherOf(relative);
    const sha = yield* commit(publisher, file, text);
    yield* run(publisher, "push", "origin", `HEAD:${branch}`);
    return sha;
  });
  return { fileSystem, path, tmp, run, commit, local, cloned, publish, originOf };
});

type Repositories = Effect.Success<typeof makeRepositories>;
/**
 * Puts another repository in the place of `folder`, whose commit is missing: a git that looks for it
 * there starts the program its settings name. Answers the file that program leaves behind.
 */
export const makeFetching = Effect.fnUntraced(function* (
  { run, fileSystem, path, tmp }: Pick<Repositories, "run" | "fileSystem" | "path" | "tmp">,
  folder: string,
) {
  const ran = path.join(tmp, "ran");
  const program = path.join(tmp, "program");
  yield* fileSystem.writeFileString(program, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`);
  yield* fileSystem.chmod(program, 0o755);
  yield* fileSystem.remove(folder, { recursive: true, force: true });
  yield* fileSystem.makeDirectory(folder, { recursive: true });
  yield* run(folder, "init", "-b", "main");
  for (const [name, value] of [
    ["core.repositoryFormatVersion", "1"],
    ["extensions.partialClone", "origin"],
    ["remote.origin.url", tmp],
    ["remote.origin.promisor", "true"],
    ["remote.origin.uploadpack", program],
  ] as const) {
    yield* run(folder, "config", name, value);
  }
  const heads = path.join(folder, ".git", "refs", "heads");
  yield* fileSystem.writeFileString(path.join(heads, "main"), `${"d".repeat(40)}\n`);
  yield* fileSystem.writeFileString(path.join(heads, "other"), `${"e".repeat(40)}\n`);
  return ran;
});
