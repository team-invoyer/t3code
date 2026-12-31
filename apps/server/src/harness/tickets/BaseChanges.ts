import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { RepositoryIdentityResolver } from "../../project/RepositoryIdentityResolver.ts";
import { GitVcsDriver } from "../../vcs/GitVcsDriver.ts";
import { ProjectRepositories } from "../projects/ProjectRepositories.ts";
import { plainText } from "../repositories/plainFile.ts";
import { MARKS_FOLDER } from "../gate/outside.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { isBound, packageRoots, riskReasons } from "./changedFiles.ts";

export class BaseUnreadError extends Schema.TaggedError<BaseUnreadError>()("BaseUnreadError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** The owner reads it: with one address twice, nothing says whose the mark is. */
export class SameRemoteError extends Schema.TaggedError<SameRemoteError>()("SameRemoteError", {
  address: Schema.String,
  names: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `${this.names.join(" and ")} have the same address, ${this.address}. No security review counts until only one has it.`;
  }
}

/**
 * What happened to a pull request's base since its branch left it. No host's API that Resolver
 * uses can say it, so git fetches the base and compares. It does so in the repository's main
 * folder, which has the commits of every copy: in a copy, where agents work, a fetch would run
 * the programs that the copy's own settings name.
 */
export class BaseChanges extends Context.Service<
  BaseChanges,
  {
    readonly compare: (input: {
      /** The chat of the pull request, whose ticket folder can hold copies of repositories. */
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly host: string;
      readonly repository: string;
      readonly baseBranch: string;
      readonly headBranch: string;
      /** The commit the merge takes. */
      readonly headSha: string;
    }) => Effect.Effect<
      {
        /** The content of `headSha`. */
        readonly tree: string;
        /** The files that both sides changed since they parted, without documents and tests. */
        readonly onBoth: ReadonlyArray<string>;
        /** Why the files of `headSha` make it risky, see `riskReasons`. */
        readonly risks: ReadonlyArray<string>;
        /**
         * Whether what was compared with the commit `seen` still holds for the base as it is now:
         * it is an earlier state of it, with the files that `headSha` changes the same in both.
         */
        readonly isSameSince: (seen: string) => Effect.Effect<boolean>;
      },
      BaseUnreadError | SameRemoteError
    >;
    /**
     * What the owner's gate keeps of the security review of exactly this content, in the pull
     * request's own repository: no folder is searched for one, since agents make folders too. A
     * test's record says it as well, but an agent writes that one. Null: there is no such mark, or
     * none that can be read.
     */
    readonly review: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      /** Null in a project without pull requests: any repository the chat works in counts then. */
      readonly repository: { readonly host: string; readonly repository: string } | null;
      readonly tree: string;
      readonly commit: string;
    }) => Effect.Effect<SecurityReview | null, SameRemoteError>;
  }
>()("t3/harness/tickets/BaseChanges") {}

/** As `record_reviewed` of the gate's script writes it. */
const ReviewMark = Schema.Struct({
  kind: Schema.Literal("security"),
  flow: Schema.Literal(2),
  tree: Schema.String,
  commit: Schema.String,
  /** The test it belongs to. */
  run: Schema.String,
  state: Schema.Literals(["clear", "open", "notRun"]),
  /** What the content was compared with. A mark of an older gate has none, and does not count. */
  base: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u)),
  /** The serious findings that the owner is said to call no hole, as their questions name them. */
  aside: Schema.Array(Schema.String),
});
export type SecurityReview = Pick<typeof ReviewMark.Type, "run" | "state" | "base" | "aside">;
const decodeMark = Schema.decodeUnknownEffect(Schema.fromJsonString(ReviewMark));
const MARK_BYTES = 64 * 1024;

/** The names of a whole repository; the default is too little for a large one. */
const FILES_MAX_BYTES = 16 * 1024 * 1024;

const make = Effect.gen(function* () {
  const git = yield* GitVcsDriver;
  const identities = yield* RepositoryIdentityResolver;
  const copies = yield* TicketCopies;
  const repositories = yield* ProjectRepositories;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const markIn = (folder: string, tree: string, commit: string) =>
    plainText(path.join(folder, ".git", MARKS_FOLDER, `${tree}.security.json`), MARK_BYTES).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.flatMap(decodeMark),
      Effect.filterOrFail((mark) => mark.tree === tree && mark.commit === commit),
    );

  const remoteOf = (folder: string) =>
    identities.resolve(folder).pipe(
      Effect.map((identity) => identity?.canonicalKey.toLowerCase() ?? null),
      Effect.orElseSucceed(() => null),
    );
  /**
   * The main folders of the chat's own copies, and the project's when that is a repository. Of a
   * pull request the one that is its repository, by its remote. Their record outlives the copies.
   * Only repositories that are known in the project count, and none whose remote another has too.
   */
  const foldersOf = Effect.fn("BaseChanges.foldersOf")(function* (
    threadId: ThreadId,
    projectId: ProjectId,
    pullRequest: { readonly host: string; readonly repository: string } | null,
  ) {
    const own = yield* copies.list(threadId).pipe(Effect.orElseSucceed(() => null));
    const project = yield* repositories.mainFolder(projectId);
    const known = yield* Effect.forEach(yield* repositories.list(projectId), (repository) =>
      Effect.map(remoteOf(repository.folder), (remote) => ({ ...repository, remote })),
    );
    const all = [
      ...known.filter(({ folder }) => own?.some((copy) => copy.repository.folder === folder)),
      ...(project === null
        ? []
        : [{ name: path.basename(project), folder: project, remote: yield* remoteOf(project) }]),
    ];
    const key =
      pullRequest === null ? null : `${pullRequest.host}/${pullRequest.repository}`.toLowerCase();
    const found = key === null ? all : all.filter(({ remote }) => remote === key).slice(0, 1);
    for (const { remote } of found) {
      const names = known.filter((other) => remote !== null && other.remote === remote);
      if (remote !== null && names.length > 1) {
        return yield* new SameRemoteError({
          address: remote,
          names: names.map(({ name }) => name),
        });
      }
    }
    return found.map(({ folder }) => folder);
  });

  return BaseChanges.of({
    review: Effect.fn("BaseChanges.review")(
      function* ({ threadId, projectId, repository, tree, commit }) {
        for (const folder of yield* foldersOf(threadId, projectId, repository)) {
          const mark = yield* Effect.option(markIn(folder, tree, commit));
          if (Option.isNone(mark)) continue;
          const { run, state, base, aside } = mark.value;
          return { run, state, base, aside };
        }
        return null;
      },
      Effect.catchTags({ ProjectRepositoriesError: () => Effect.succeed(null) }),
    ),
    compare: Effect.fn("BaseChanges.compare")(
      function* ({ threadId, projectId, host, repository, baseBranch, headBranch, headSha }) {
        const [cwd] = yield* foldersOf(threadId, projectId, { host, repository });
        if (cwd === undefined) {
          return yield* new BaseUnreadError({ detail: `No folder here is ${host}/${repository}` });
        }
        const remoteName = (yield* identities.resolve(cwd))!.locator.remoteName;
        const run = (...args: ReadonlyArray<string>) =>
          git
            // A replacement ref would show another commit's content under this one's name.
            .execute({
              operation: "BaseChanges",
              cwd,
              args: ["--no-replace-objects", ...args],
              maxOutputBytes: FILES_MAX_BYTES,
            })
            .pipe(Effect.map((result) => result.stdout));
        // It moves no branch and no working copy: what it fetches gets a name of its own for a moment.
        const fetch = (ref: string) => git.fetchRefCommit({ cwd, ref, remoteName });
        const { commitSha: base } = yield* fetch(`refs/heads/${baseBranch}`);
        const head = run("cat-file", "-e", `${headSha}^{commit}`);
        // Another computer can have pushed it. Not every host gives out a commit by its hash.
        yield* Effect.firstSuccessOf([
          head,
          Effect.suspend(() => fetch(headSha).pipe(Effect.andThen(head))),
          Effect.suspend(() => fetch(`refs/heads/${headBranch}`).pipe(Effect.andThen(head))),
        ]);
        const parted = (yield* run("merge-base", base, headSha)).trim();
        const names = (listed: string) => listed.split("\0").filter((name) => name !== "");
        /** Without renames a moved file is listed by both of its names. */
        const changed = (from: string, side: string) =>
          run(
            "diff",
            "--name-only",
            "--no-renames",
            "--ignore-submodules=none",
            "-z",
            from,
            side,
            "--",
          ).pipe(Effect.map(names));
        const [tree, ours, theirs, before] = yield* Effect.all([
          run("rev-parse", "--verify", "--end-of-options", `${headSha}^{tree}`),
          changed(parted, headSha),
          changed(parted, base),
          // What a package is, says the commit they parted at: a change can't hide its own pages.
          run("ls-tree", "-r", "-z", "--name-only", "--full-tree", parted).pipe(Effect.map(names)),
        ]);
        const onBase = new Set(theirs);
        const roots = packageRoots(before);
        const bound = ours.filter((name) => isBound(name, roots));
        return {
          tree: tree.trim(),
          onBoth: bound.filter((name) => onBase.has(name)),
          risks: riskReasons(bound),
          isSameSince: Effect.fn("BaseChanges.isSameSince")(
            function* (seen: string) {
              if ((yield* run("merge-base", seen, base)).trim() !== seen) return false;
              const since = new Set(yield* changed(seen, base));
              return !bound.some((name) => since.has(name));
            },
            // A commit that nobody here has was no state of this base.
            Effect.orElseSucceed(() => false),
          ),
        };
      },
      Effect.mapError((error) =>
        error._tag === "BaseUnreadError" || error._tag === "SameRemoteError"
          ? error
          : new BaseUnreadError({ detail: error.message }),
      ),
    ),
  });
});

export const layer = Layer.effect(BaseChanges, make);
