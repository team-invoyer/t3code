import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { isWithinRoot } from "../../workspace/KnownWorkspaces.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import { ITSELF, knownAmong } from "../../workspace/knownRepositories.ts";
import { discoverFolders, foundFolders } from "../../workspace/WorkspaceFolders.ts";

// What counts as a project with several repositories, and where a ticket's copy of one starts.
// A main folder may stand on any ticket's branch with unfinished work, so nothing here reads what
// it has checked out.

const REMOTE = "origin";
const FETCH_TIMEOUT = "60 seconds";
const SET_HEAD_TIMEOUT_MS = 10_000;
/** The main branches a repository without a remote may have, in this order. */
export const LOCAL_MAIN_BRANCHES = ["main", "master"];

export interface ProjectRepository {
  /** Where it lies in the project's folder, so `<project>/<name>` is its main folder. */
  readonly name: string;
  readonly folder: string;
}

export class ProjectRepositoriesError extends Schema.TaggedError<ProjectRepositoriesError>()(
  "ProjectRepositoriesError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ProjectRepositories extends Context.Service<
  ProjectRepositories,
  {
    /** The known repositories inside the project's folder, without submodules, by name. */
    readonly list: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<ProjectRepository>, ProjectRepositoriesError>;
    /** The project's folder is no repository and holds at least one. */
    readonly several: (projectId: ProjectId) => Effect.Effect<boolean, ProjectRepositoriesError>;
    /**
     * Where the worktrees of a project with one repository are registered; null without one, and
     * when the project's folder became a repository that the owner did not add.
     */
    readonly mainFolder: (
      projectId: ProjectId,
    ) => Effect.Effect<string | null, ProjectRepositoriesError>;
    /** Fails, and says so, when what is named so is new and the owner did not add it yet. */
    readonly refuseNew: (
      projectId: ProjectId,
      nameOrPath: string,
    ) => Effect.Effect<void, ProjectRepositoriesError>;
    /** By name, by main folder or by a path in a ticket folder of the project. */
    readonly resolve: (
      projectId: ProjectId,
      nameOrPath: string,
    ) => Effect.Effect<ProjectRepository, ProjectRepositoriesError>;
    /** What a copy starts from: fetches, and names the exact commit. */
    readonly start: (
      repository: ProjectRepository,
    ) => Effect.Effect<
      { readonly commit: string; readonly base: string },
      ProjectRepositoriesError
    >;
    /** The `base` of `start` as it was last known, without asking the remote; null when unknown. */
    readonly knownBase: (
      repository: ProjectRepository,
    ) => Effect.Effect<string | null, ProjectRepositoriesError>;
    /** The commit the remote has on `branch` now, fetched; null when there is no such branch. */
    readonly remoteBranch: (
      repository: ProjectRepository,
      branch: string,
    ) => Effect.Effect<string | null, ProjectRepositoriesError>;
  }
>()("t3/harness/projects/ProjectRepositories") {}

const unread = (cause: unknown) =>
  new ProjectRepositoriesError({ detail: "The project's repositories could not be read.", cause });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const taskFolders = yield* TaskFolderStore.TaskFolderStore;
  const git = yield* GitVcsDriver.GitVcsDriver;

  const rootOf = Effect.fn("ProjectRepositories.rootOf")(function* (projectId: ProjectId) {
    const project = yield* projects.get(projectId).pipe(Effect.mapError(unread));
    if (Option.isNone(project)) return yield* unread(`Project ${projectId} was not found.`);
    return path.resolve(project.value.workspaceRoot);
  });
  const repositoriesIn = (root: string) =>
    discoverFolders(root).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.map((folders) =>
        folders
          .map((folder) => ({ name: path.relative(root, folder.path), folder: folder.path }))
          .toSorted((left, right) => left.name.localeCompare(right.name)),
      ),
    );
  /** As T3 decides it: tools can leave a `.git` folder that holds no repository. */
  const isRepository = Effect.fn("ProjectRepositories.isRepository")(
    function* (folder: string) {
      const entry = yield* fileSystem.stat(path.join(folder, ".git"));
      return (
        entry.type !== "Directory" || (yield* fileSystem.exists(path.join(folder, ".git", "HEAD")))
      );
    },
    Effect.orElseSucceed(() => false),
  );
  const real = (folder: string) =>
    fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => folder));

  const list: ProjectRepositories["Service"]["list"] = Effect.fn("ProjectRepositories.list")(
    function* (projectId) {
      return yield* repositoriesIn(yield* rootOf(projectId));
    },
  );

  const several: ProjectRepositories["Service"]["several"] = Effect.fn(
    "ProjectRepositories.several",
  )(function* (projectId) {
    const root = yield* rootOf(projectId);
    return !(yield* isRepository(root)) && (yield* repositoriesIn(root)).length > 0;
  });

  const mainFolder: ProjectRepositories["Service"]["mainFolder"] = Effect.fn(
    "ProjectRepositories.mainFolder",
  )(function* (projectId) {
    const root = yield* rootOf(projectId);
    if (yield* isRepository(root)) {
      const known = knownAmong(yield* real(root), [ITSELF]);
      if (!known.has(ITSELF)) return null;
    }
    const common = yield* git
      .execute({
        operation: "ProjectRepositories.mainFolder",
        cwd: root,
        args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        allowNonZeroExit: true,
      })
      .pipe(Effect.mapError(unread));
    return common.exitCode === 0 ? path.dirname(common.stdout.trim()) : null;
  });

  const refuseNew: ProjectRepositories["Service"]["refuseNew"] = Effect.fn(
    "ProjectRepositories.refuseNew",
  )(function* (projectId, nameOrPath) {
    const root = yield* rootOf(projectId);
    const found = yield* foundFolders(root).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    if (found === null) return;
    const target = path.resolve(root, nameOrPath);
    const named = found.folders.find((folder) => isWithinRoot(path, target, folder.path));
    const known = knownAmong(
      found.realRoot,
      found.folders.map(({ nameThere }) => nameThere),
    );
    if (named === undefined || known.has(named.nameThere)) return;
    return yield* new ProjectRepositoriesError({
      detail: `${named.nameThere} is new in this project. The owner adds it under Projects first.`,
    });
  });

  const resolve: ProjectRepositories["Service"]["resolve"] = Effect.fn(
    "ProjectRepositories.resolve",
  )(function* (projectId, nameOrPath) {
    const root = yield* rootOf(projectId);
    const repositories = yield* repositoriesIn(root);
    const target = path.resolve(root, nameOrPath);
    const ticketFolder = yield* taskFolders.findContaining(target).pipe(Effect.mapError(unread));
    // A ticket folder mirrors the project's folder, so a copy lies where its repository does.
    const mirrored =
      ticketFolder?.projectId === projectId
        ? [
            path.relative(ticketFolder.projectPath, target),
            path.relative(yield* real(ticketFolder.projectPath), yield* real(target)),
          ].map((relative) => path.resolve(root, relative))
        : [];
    const found = repositories.find((repository) =>
      [target, ...mirrored].some((candidate) => isWithinRoot(path, candidate, repository.folder)),
    );
    if (found !== undefined) return found;
    yield* refuseNew(projectId, nameOrPath);
    return yield* new ProjectRepositoriesError({
      detail: `"${nameOrPath}" is not a repository of this project. It has: ${repositories.map(({ name }) => name).join(", ")}.`,
    });
  });

  const unreachable = (name: string) =>
    new ProjectRepositoriesError({
      detail: `${name} could not be fetched from GitHub, so no copy was made. Try again when it can be reached.`,
    });
  const hasRemote = (folder: string) =>
    git.remoteExists({ cwd: folder, remoteName: REMOTE }).pipe(Effect.mapError(unread));
  /** Null when the remote answers that it has no such branch. */
  const fetchBranch = ({ name, folder }: ProjectRepository, branch: string) =>
    git
      .fetchWorktreeBaseCommit({
        cwd: folder,
        refName: branch,
        remote: { remoteName: REMOTE, branchName: branch },
      })
      .pipe(
        Effect.timeout(FETCH_TIMEOUT),
        Effect.tapError((cause) =>
          Effect.logWarning("Resolver could not fetch a repository's branch", { branch, cause }),
        ),
        Effect.mapError(() => unreachable(name)),
      );

  const remoteBranch: ProjectRepositories["Service"]["remoteBranch"] = Effect.fn(
    "ProjectRepositories.remoteBranch",
  )(function* (repository, branch) {
    if (!(yield* hasRemote(repository.folder))) return null;
    return (yield* fetchBranch(repository, branch))?.commitSha ?? null;
  });

  const localMain = Effect.fn("ProjectRepositories.localMain")(function* (folder: string) {
    for (const base of LOCAL_MAIN_BRANCHES) {
      const resolved = yield* git
        .execute({
          operation: "ProjectRepositories.localMain",
          cwd: folder,
          args: ["rev-parse", "--verify", "--quiet", `refs/heads/${base}^{commit}`],
          allowNonZeroExit: true,
        })
        .pipe(Effect.mapError(unread));
      if (resolved.exitCode === 0) return { commit: resolved.stdout.trim(), base };
    }
    return null;
  });
  const remoteMain = (folder: string) =>
    git.resolveDefaultBranchName(folder, REMOTE).pipe(Effect.mapError(unread));

  const knownBase: ProjectRepositories["Service"]["knownBase"] = Effect.fn(
    "ProjectRepositories.knownBase",
  )(function* ({ folder }) {
    if (!(yield* hasRemote(folder))) return (yield* localMain(folder))?.base ?? null;
    const main = yield* remoteMain(folder);
    return main === null ? null : `${REMOTE}/${main}`;
  });

  const start: ProjectRepositories["Service"]["start"] = Effect.fn("ProjectRepositories.start")(
    function* (repository) {
      const { name, folder } = repository;
      const unsaid = new ProjectRepositoriesError({
        detail: `GitHub does not say which branch of ${name} is the main one, so no copy was made.`,
      });
      if (!(yield* hasRemote(folder))) return (yield* localMain(folder)) ?? (yield* unsaid);
      const known = remoteMain(folder);
      const ask = git
        .execute({
          operation: "ProjectRepositories.setHead",
          cwd: folder,
          args: ["remote", "set-head", REMOTE, "--auto"],
          env: { GIT_TERMINAL_PROMPT: "0" },
          timeoutMs: SET_HEAD_TIMEOUT_MS,
        })
        .pipe(Effect.ignore);
      const main = (yield* known) ?? (yield* ask.pipe(Effect.andThen(known)));
      if (main === null) return yield* unsaid;
      const fetched = yield* fetchBranch(repository, main);
      if (fetched === null) return yield* unreachable(name);
      return { commit: fetched.commitSha, base: fetched.remoteRefName };
    },
  );

  return ProjectRepositories.of({
    list,
    several,
    mainFolder,
    refuseNew,
    resolve,
    start,
    knownBase,
    remoteBranch,
  });
});

export const layer = Layer.effect(ProjectRepositories, make);
