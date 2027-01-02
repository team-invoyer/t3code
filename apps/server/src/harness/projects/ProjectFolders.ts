import {
  type HarnessProjectFolderChoice,
  HarnessProjectError,
  type HarnessProjectErrorReason,
  type HarnessProjectList,
  type HarnessProjectRepository,
  type HarnessProjectRow,
} from "@t3tools/contracts/harnessProjects";
import type { TicketProject } from "@t3tools/contracts/tickets";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";
import { plainRepository } from "../gate/gitPush.ts";
import { isOwnerConfirmation, type OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { jsonState } from "../units/jsonState.ts";
import { isFilesystemRoot } from "../../worktreesDirectory.ts";
import { KnownRepositories } from "./KnownRepositories.ts";
import { ProjectWorkspaces } from "./ProjectWorkspaces.ts";
import { pickFolderName, projectSlug, slugVariants } from "./slug.ts";

const REPOSITORIES_CONCURRENCY = 8;
const REPOSITORIES_WAIT = "10 seconds";

// Every Invoyer project works in one folder: an existing repo folder for it (owner, 2026-12-20),
// else one generated under one root (owner, 2026-12-18). A link is kept after unlinking
// (linked: false) so linking again can reuse the same folder; folders are absolute, so changing
// the root never moves a folder already given out.

const LinkSchema = Schema.Struct({
  invoyerProjectId: Schema.Number,
  name: Schema.String,
  folder: Schema.String,
  linked: Schema.Boolean,
});
type Link = typeof LinkSchema.Type;
const StateSchema = Schema.Struct({
  root: Schema.NullOr(Schema.String),
  links: Schema.Array(LinkSchema),
});
type State = typeof StateSchema.Type;

type Run<A> = Effect.Effect<A, HarnessProjectError>;
type Scan = {
  readonly root: string;
  readonly onDisk: ReadonlyArray<string>;
  /** The repository each of the root's folders is a clone of, by folder name; no worktrees. */
  readonly clones: ReadonlyMap<string, string>;
  readonly t3Folders: ReadonlyArray<{ readonly folder: string; readonly title: string }>;
  /** realKey of each link's folder, by Invoyer project id. */
  readonly linkKeys: ReadonlyMap<number, string>;
  /** realKeys of folders never offered from T3: the root, its ancestors and home. */
  readonly rootKey: string;
  readonly homeKey: string;
};

export class ProjectFolders extends Context.Service<
  ProjectFolders,
  {
    readonly root: () => Run<string>;
    readonly setRoot: (root: string) => Run<string>;
    /** The folder a linked Invoyer project works in; null when it is not linked. */
    readonly folderFor: (invoyerProjectId: number) => Run<string | null>;
    /**
     * Links `project` to `folder`, which must be one of its offered choices (default: the first),
     * creating the folder if missing, and records the link.
     */
    readonly link: (project: TicketProject, folder?: string) => Run<HarnessProjectRow>;
    /** Stops the folder's running sessions first; the folder, branches and commits stay. */
    readonly unlink: (invoyerProjectId: number) => Run<{ readonly stoppedSessions: number }>;
    /** One row per Invoyer project, plus linked ones Invoyer no longer lists. */
    readonly list: (invoyerProjects: ReadonlyArray<TicketProject>) => Run<HarnessProjectList>;
    /** The owner adds a repository that is new in a linked project's folder, as it was shown. */
    readonly addRepository: (
      owner: OwnerConfirmation | null,
      input: { readonly invoyerProjectId: number } & Pick<
        HarnessProjectRepository,
        "name" | "folder" | "remote"
      >,
    ) => Run<{ readonly repositories: ReadonlyArray<HarnessProjectRepository> }>;
  }
>()("t3/harness/projects/ProjectFolders") {}

const failWith =
  (operation: string, reason: HarnessProjectErrorReason) => (cause: { readonly message: string }) =>
    new HarnessProjectError({ operation, reason, detail: cause.message });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaces = yield* ProjectWorkspaces;
  const known = yield* KnownRepositories;
  const tickets = yield* TicketService;
  const home = yield* HostProcess.HomeDirectory;
  const store = yield* jsonState("harness-projects.json", StateSchema, {
    root: null,
    links: [],
  } as State);

  const rootOf = (state: State) => state.root ?? path.join(home, "Code");
  const read = store.read.pipe(Effect.mapError(failWith("read", "io")));

  const isPlainFolder = Effect.fn("ProjectFolders.isPlainFolder")(
    function* (root: string, name: string) {
      const info = yield* fileSystem.stat(path.join(root, name));
      const real = yield* fileSystem.realPath(path.join(root, name));
      return (
        info.type === "Directory" && real === path.join(yield* fileSystem.realPath(root), name)
      );
    },
    Effect.orElseSucceed(() => false),
  );

  // macOS folders are case-insensitive, and a folder may be reached through a symlinked parent.
  const realKey = (folder: string) =>
    fileSystem.realPath(folder).pipe(
      Effect.catch(() =>
        Effect.map(fileSystem.realPath(path.dirname(folder)), (parent) =>
          path.join(parent, path.basename(folder)),
        ),
      ),
      Effect.orElseSucceed(() => folder),
      Effect.map((real) => real.toLowerCase()),
    );

  // What `list` and `link` read once per call: the root's entries, the T3 projects' folders and
  // the real paths of the links' folders.
  const scan = Effect.fn("ProjectFolders.scan")(function* (state: State): Effect.fn.Return<Scan> {
    const root = rootOf(state);
    const onDisk = yield* fileSystem.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
    const t3Folders = yield* workspaces
      .projectFolders()
      .pipe(Effect.orElseSucceed((): ReadonlyArray<{ folder: string; title: string }> => []));
    const linkKeys = new Map(
      yield* Effect.forEach(state.links, (link) =>
        Effect.map(realKey(link.folder), (key) => [link.invoyerProjectId, key] as const),
      ),
    );
    const clones = new Map(
      onDisk.flatMap((name) => {
        const { remote } = plainRepository(path.join(root, name));
        return remote === null
          ? []
          : [[name, sourceControlDefinitions.repositoryKeyFromRemote(remote)] as const];
      }),
    );
    return {
      root,
      onDisk,
      clones,
      t3Folders,
      linkKeys,
      rootKey: yield* realKey(root),
      homeKey: yield* realKey(home),
    };
  });

  /** What Invoyer says each project's repositories are; one it does not tell goes by its name. */
  const repositoriesOf = (projects: ReadonlyArray<TicketProject>) =>
    Effect.forEach(
      projects,
      ({ id }) =>
        tickets.repositories(id).pipe(
          Effect.catch((error) =>
            Effect.logWarning("A project's repositories could not be read", { id, error }).pipe(
              Effect.as([]),
            ),
          ),
          Effect.map((remotes): [number, ReadonlyArray<string>] => [
            id,
            remotes.map(sourceControlDefinitions.repositoryKeyFromRemote),
          ]),
        ),
      { concurrency: REPOSITORIES_CONCURRENCY },
    ).pipe(
      Effect.timeoutOption(REPOSITORIES_WAIT),
      Effect.map((all) => new Map(Option.getOrElse(all, () => []))),
    );

  const isDirectory = (folder: string) =>
    fileSystem.stat(folder).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );

  /**
   * The folders `project` may take, default first: clones of its repositories in the root, then
   * folders named like it (a T3 project's folder, then those in the root), then its kept folder
   * from an earlier link, else a generated one. A folder another link holds is never offered.
   * Under the store lock when linking, so two links cannot be handed the same folder.
   */
  const candidatesOf = Effect.fn("ProjectFolders.candidatesOf")(function* (
    state: State,
    project: TicketProject,
    repositories: ReadonlyArray<string>,
    { root, onDisk, clones, t3Folders, linkKeys, rootKey, homeKey }: Scan,
  ) {
    const own = state.links.find((link) => link.invoyerProjectId === project.id);
    const others = state.links.filter((link) => link.invoyerProjectId !== project.id);
    const held = new Set([...linkKeys].filter(([id]) => id !== project.id).map(([, key]) => key));
    const ownKey = linkKeys.get(project.id);
    const variants = new Set(slugVariants(project.name));
    const choices: Array<HarnessProjectFolderChoice> = [];
    const seen = new Set<string>();
    const offer = Effect.fn("ProjectFolders.offer")(function* (folder: string, existing: boolean) {
      const key = yield* realKey(folder);
      if (held.has(key) || seen.has(key)) return;
      seen.add(key);
      choices.push({ folder, existing });
    });

    for (const repository of repositories) {
      const nameRank = (name: string) =>
        variants.has(name.toLowerCase())
          ? 0
          : name.toLowerCase() === path.basename(repository)
            ? 1
            : 2;
      const names = onDisk
        .filter((name) => clones.get(name) === repository)
        .toSorted((left, right) => nameRank(left) - nameRank(right) || left.localeCompare(right));
      for (const name of names) {
        if (yield* isPlainFolder(root, name)) yield* offer(path.join(root, name), true);
      }
    }
    for (const t3 of t3Folders) {
      const matches =
        variants.has(projectSlug(t3.title)) || variants.has(path.basename(t3.folder).toLowerCase());
      if (!matches || !path.isAbsolute(t3.folder)) continue;
      if (isFilesystemRoot(path.resolve(t3.folder), path)) continue;
      const key = yield* realKey(t3.folder);
      // The project's kept folder is offered after the root's folders, not here (repo first).
      if (key === ownKey || key === homeKey || key === rootKey) continue;
      if (rootKey.startsWith(key.endsWith(path.sep) ? key : key + path.sep)) continue;
      if (yield* isDirectory(t3.folder)) yield* offer(t3.folder, true);
    }
    for (const name of onDisk) {
      if (variants.has(name.toLowerCase()) && (yield* isPlainFolder(root, name))) {
        yield* offer(path.join(root, name), true);
      }
    }
    if (own !== undefined) yield* offer(own.folder, yield* isDirectory(own.folder));
    if (choices.length > 0) return choices;

    const slug = projectSlug(project.name);
    if (slug === "") {
      return yield* new HarnessProjectError({
        operation: "link",
        reason: "invalid",
        detail: `"${project.name}" gives no folder name.`,
      });
    }
    const taken = new Set([
      ...onDisk.map((name) => name.toLowerCase()),
      ...others
        .filter((link) => path.dirname(link.folder) === root)
        .map((link) => path.basename(link.folder).toLowerCase()),
    ]);
    return [
      {
        folder: path.join(
          root,
          pickFolderName(slug, (name) => taken.has(name)),
        ),
        existing: false,
      },
    ];
  });

  const root: ProjectFolders["Service"]["root"] = () => Effect.map(read, rootOf);

  const setRoot: ProjectFolders["Service"]["setRoot"] = Effect.fn("ProjectFolders.setRoot")(
    function* (input) {
      const expanded = expandHomePath(input.trim(), home);
      const resolved = path.resolve(expanded);
      if (!path.isAbsolute(expanded) || isFilesystemRoot(resolved, path)) {
        return yield* new HarnessProjectError({
          operation: "setRoot",
          reason: "invalid",
          detail: "The root folder must be an absolute folder (or start with ~/), not /.",
        });
      }
      yield* store
        .update((state) => Effect.succeed([undefined, { ...state, root: resolved }] as const))
        .pipe(Effect.mapError(failWith("setRoot", "io")));
      return resolved;
    },
  );

  const folderFor: ProjectFolders["Service"]["folderFor"] = (id) =>
    Effect.map(
      read,
      (state) =>
        state.links.find((link) => link.invoyerProjectId === id && link.linked)?.folder ?? null,
    );

  const running = (folder: string) =>
    workspaces.runningSessions(folder).pipe(Effect.mapError(failWith("list", "unexpected")));

  const link: ProjectFolders["Service"]["link"] = Effect.fn("ProjectFolders.link")(
    function* (project, chosen) {
      const repositories = (yield* repositoriesOf([project])).get(project.id) ?? [];
      const folder = yield* store
        .update((state) =>
          Effect.gen(function* () {
            const own = state.links.find(
              (link) => link.invoyerProjectId === project.id && link.linked,
            );
            const choices =
              own === undefined
                ? yield* candidatesOf(state, project, repositories, yield* scan(state))
                : [{ folder: own.folder, existing: true }];
            const pick =
              chosen === undefined ? choices[0] : choices.find((c) => c.folder === chosen);
            if (pick === undefined) {
              return yield* new HarnessProjectError({
                operation: "link",
                reason: "invalid",
                detail: `"${chosen}" is not a folder offered for ${project.name}.`,
              });
            }
            const folder = pick.folder;
            yield* fileSystem
              .makeDirectory(folder, { recursive: true })
              .pipe(Effect.mapError(failWith("link", "io")));
            const entry: Link = {
              invoyerProjectId: project.id,
              name: project.name,
              folder,
              linked: true,
            };
            const links = state.links.some((link) => link.invoyerProjectId === project.id)
              ? state.links.map((link) => (link.invoyerProjectId === project.id ? entry : link))
              : [...state.links, entry];
            return [folder, { ...state, links }] as const;
          }),
        )
        .pipe(
          Effect.catchTags({
            HarnessStateError: (error) => Effect.fail(failWith("link", "io")(error)),
          }),
        );
      yield* known.begin(folder);
      yield* workspaces
        .ensureProject({ folder, title: project.name })
        .pipe(Effect.mapError(failWith("link", "unexpected")));
      return {
        invoyerProjectId: project.id,
        name: project.name,
        folder,
        linked: true,
        runningSessions: yield* running(folder),
        choices: [],
      };
    },
  );

  const unlink: ProjectFolders["Service"]["unlink"] = Effect.fn("ProjectFolders.unlink")(
    function* (id) {
      const folder = yield* folderFor(id);
      if (folder === null) {
        return yield* new HarnessProjectError({
          operation: "unlink",
          reason: "not-linked",
          detail: `Project ${id} is not linked.`,
        });
      }
      const stoppedSessions = yield* workspaces
        .stopSessions(folder)
        .pipe(Effect.mapError(failWith("unlink", "unexpected")));
      yield* store
        .update((state) =>
          Effect.succeed([
            undefined,
            {
              ...state,
              links: state.links.map((link) =>
                link.invoyerProjectId === id ? { ...link, linked: false } : link,
              ),
            },
          ] as const),
        )
        .pipe(Effect.mapError(failWith("unlink", "io")));
      return { stoppedSessions };
    },
  );

  const list: ProjectFolders["Service"]["list"] = Effect.fn("ProjectFolders.list")(
    function* (invoyerProjects) {
      const state = yield* read;
      const scanned = yield* scan(state);
      const listed = new Set(invoyerProjects.map((project) => project.id));
      const orphans = state.links
        .filter((link) => link.linked && !listed.has(link.invoyerProjectId))
        .map((link) => ({ id: link.invoyerProjectId, name: link.name }));
      const isLinked = new Set(
        state.links.filter((link) => link.linked).map((link) => link.invoyerProjectId),
      );
      // Without a clone in the root there is nothing to compare, and nothing to ask.
      const invoyerRepositories = yield* repositoriesOf(
        scanned.clones.size === 0 ? [] : invoyerProjects.filter(({ id }) => !isLinked.has(id)),
      );
      const projects = yield* Effect.forEach([...invoyerProjects, ...orphans], (project) =>
        Effect.gen(function* () {
          const linked = state.links.find(
            (link) => link.invoyerProjectId === project.id && link.linked,
          );
          if (linked === undefined) {
            const choices = yield* candidatesOf(
              state,
              project,
              invoyerRepositories.get(project.id) ?? [],
              scanned,
            ).pipe(Effect.orElseSucceed((): ReadonlyArray<HarnessProjectFolderChoice> => []));
            return {
              invoyerProjectId: project.id,
              name: project.name,
              folder: choices[0]?.folder ?? "",
              linked: false,
              runningSessions: 0,
              choices,
            };
          }
          const repositories = yield* known.list(linked.folder);
          return {
            invoyerProjectId: project.id,
            name: project.name,
            folder: linked.folder,
            linked: true,
            runningSessions: yield* running(linked.folder),
            choices: [],
            ...(repositories.length === 0 ? {} : { repositories }),
          };
        }),
      );
      return { root: rootOf(state), projects };
    },
  );

  const addRepository: ProjectFolders["Service"]["addRepository"] = Effect.fn(
    "ProjectFolders.addRepository",
  )(function* (owner, { invoyerProjectId, ...shown }) {
    const refuse = (reason: HarnessProjectErrorReason, detail: string) =>
      new HarnessProjectError({ operation: "addRepository", reason, detail });
    if (!isOwnerConfirmation(owner)) {
      return yield* refuse("owner-confirmation-required", "Only the owner adds a repository.");
    }
    const folder = yield* folderFor(invoyerProjectId);
    if (folder === null) {
      return yield* refuse("not-linked", `Project ${invoyerProjectId} is not linked.`);
    }
    yield* known.add(folder, shown, workspaces.endIdleChats(folder)).pipe(
      Effect.catchTags({
        ProjectWorkspacesError: (error) => Effect.fail(refuse("unexpected", error.message)),
        RepositoryRefused: ({ detail }) => Effect.fail(refuse("invalid", detail)),
        HarnessStateError: (error) => Effect.fail(refuse("io", error.message)),
      }),
    );
    return { repositories: yield* known.list(folder) };
  });

  return ProjectFolders.of({ root, setRoot, folderFor, link, unlink, list, addRepository });
});

export const layer = Layer.effect(ProjectFolders, make);
