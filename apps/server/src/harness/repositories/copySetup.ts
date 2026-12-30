import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProcessRunner from "../../processRunner.ts";
import { WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../../vcs/VcsProcess.ts";
import { isOwnCopy } from "./gitData.ts";
import { plainText } from "./plainFile.ts";

// What a fresh worktree lacks to run: git leaves out the ignored `.env`, `vendor` and
// `node_modules`. `.env` stays one file for all copies and is only linked, never read; the two
// folders are the copy's own, so an install in a copy never changes the main folder's.

const GIT_TIMEOUT = "10 seconds";
/** For `vendor` and `node_modules` together: they are cloned side by side. */
const CLONE_TIMEOUT = "60 seconds";
/** Many times what a large project's needs. */
const LOCK_BYTES = 20 * 1024 * 1024;
const CLONED_FOLDERS = [
  { name: "vendor", install: "composer install" },
  { name: "node_modules", install: "npm install" },
];

/**
 * Links `.env` and clones `vendor` and `node_modules` into a copy, each only when git ignores it
 * there and the copy has none. Answers notes for whoever works in the copy; it never fails.
 */
export const prepareCopy = Effect.fn("HarnessRepositories.prepareCopy")(function* (input: {
  readonly mainFolder: string;
  /** Whose `vendor` and `node_modules` it gets: the main folder, or the ticket's copy. */
  readonly from: string;
  readonly copy: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;

  const exists = (target: string) =>
    fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false));
  const isLink = (target: string) =>
    fileSystem.readLink(target).pipe(Effect.option, Effect.map(Option.isSome));
  const succeeds = (command: string, args: ReadonlyArray<string>, timeout: Duration.Input) =>
    processes.run({ command, args, timeout, outputMode: "truncate" }).pipe(
      Effect.map((result) => result.code === 0),
      Effect.orElseSucceed(() => false),
    );
  /** `name` ends in `/` for a folder: a rule may name folders only. */
  const wanted = Effect.fnUntraced(function* (source: string, name: string) {
    const target = path.join(input.copy, name);
    return (
      (yield* exists(path.join(source, name))) &&
      !(yield* exists(target)) &&
      !(yield* isLink(path.resolve(target))) &&
      (yield* succeeds(
        "git",
        [
          ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
          "-C",
          input.copy,
          "check-ignore",
          "--quiet",
          "--",
          name,
        ],
        GIT_TIMEOUT,
      ))
    );
  });

  const linkEnv = Effect.gen(function* () {
    if (!(yield* wanted(input.mainFolder, ".env"))) return [];
    return yield* fileSystem
      .symlink(path.join(input.mainFolder, ".env"), path.join(input.copy, ".env"))
      .pipe(
        Effect.as([]),
        Effect.orElseSucceed(() => [".env could not be linked, so the copy has none."]),
      );
  });

  const lockOf = Effect.fnUntraced(function* (folder: string) {
    const file = path.join(folder, "composer.lock");
    return (yield* isLink(file)) ? null : yield* plainText(file, LOCK_BYTES);
  });

  const clone = Effect.fnUntraced(function* ({ name, install }: (typeof CLONED_FOLDERS)[number]) {
    if (!(yield* wanted(input.from, `${name}/`))) return [];
    const source = path.join(input.from, name);
    const target = path.join(input.copy, name);
    const ofMain = input.from === input.mainFolder;
    // The ticket's copy is written by agents, who can't read all that this server can.
    if (!ofMain && (yield* isLink(source))) {
      return [`${name} is only a link in the ticket's copy. Run ${install} in the copy.`];
    }
    const discard = fileSystem
      .remove(target, { recursive: true, force: true })
      .pipe(Effect.ignore({ log: true }));
    // `-c` clones on macOS without using space; where `cp` has no such option it copies. `-H`: a
    // main folder's that is itself a link gives its content, or the copy would share it after all.
    const args = ["-R", ...(ofMain ? ["-H"] : []), source, target];
    const cloned = yield* succeeds("cp", ["-c", ...args], CLONE_TIMEOUT).pipe(
      Effect.flatMap((done) =>
        done
          ? Effect.succeed(true)
          : discard.pipe(Effect.andThen(succeeds("cp", args, CLONE_TIMEOUT))),
      ),
      Effect.timeoutOption(CLONE_TIMEOUT),
      Effect.onInterrupt(() => discard),
    );
    if (!Option.getOrElse(cloned, () => false)) {
      yield* discard;
      const why = Option.isNone(cloned) ? "took too long to copy" : "could not be copied";
      return [`${name} ${why}. Run ${install} in the copy.`];
    }
    if (name !== "vendor" || (yield* lockOf(input.from)) === (yield* lockOf(input.copy))) return [];
    const came = ofMain ? "comes from the main folder" : "was copied";
    return [`vendor ${came}, but composer.lock differs. Run composer install in the copy.`];
  });

  const notes = yield* Effect.all([linkEnv, ...CLONED_FOLDERS.map(clone)], {
    concurrency: "unbounded",
  });
  return notes.flat();
});

/**
 * Prepares the copies T3 just made for a new chat, before its first turn. T3 alone does nothing;
 * a reference, so T3's launch works without Resolver.
 */
export class CopySetup extends Context.Reference<
  (input: {
    readonly taskFolder: TaskFolder;
    /** The folder the chat's parent works in, if that is one with copies. */
    readonly parentFolder: TaskFolder | null;
  }) => Effect.Effect<void>
>("t3/harness/repositories/copySetup/CopySetup", { defaultValue: () => () => Effect.void }) {}

export const layer = Layer.effect(
  CopySetup,
  Effect.gen(function* () {
    const services = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | ProcessRunner.ProcessRunner
    >();
    return ({ taskFolder, parentFolder }) =>
      Effect.forEach(
        taskFolder.repositories,
        ({ repositoryPath, worktreePath }) => {
          const from = parentFolder?.repositories.find(
            (copy) => copy.repositoryPath === repositoryPath,
          );
          if (from === undefined) return Effect.void;
          return isOwnCopy(from).pipe(
            Effect.flatMap((own) =>
              prepareCopy({
                mainFolder: repositoryPath,
                from: own ? from.worktreePath : repositoryPath,
                copy: worktreePath,
              }),
            ),
            Effect.flatMap((notes) =>
              notes.length === 0
                ? Effect.void
                : Effect.logInfo("Resolver: a sub-session's copy is not complete", {
                    copy: worktreePath,
                    notes,
                  }),
            ),
          );
        },
        { discard: true },
      ).pipe(Effect.provideContext(services));
  }),
);
