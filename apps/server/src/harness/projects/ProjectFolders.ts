import {
  HarnessProjectError,
  type HarnessProjectErrorReason,
  type HarnessProjectList,
  type HarnessProjectRow,
} from "@t3tools/contracts/harnessProjects";
import type { TicketProject } from "@t3tools/contracts/tickets";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { jsonState } from "../units/jsonState.ts";
import { isFilesystemRoot } from "../../worktreesDirectory.ts";
import { ProjectWorkspaces } from "./ProjectWorkspaces.ts";
import { pickFolderName, projectSlug } from "./slug.ts";

// Every Invoyer project works in one generated folder under one root (owner, 2026-12-18). A link
// is kept after unlinking (linked: false) so linking again reuses the same folder; folders are
// absolute, so changing the root never moves a folder already given out.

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

export class ProjectFolders extends Context.Service<
  ProjectFolders,
  {
    readonly root: () => Run<string>;
    readonly setRoot: (root: string) => Run<string>;
    /** The folder a linked Invoyer project works in; null when it is not linked. */
    readonly folderFor: (invoyerProjectId: number) => Run<string | null>;
    /** Creates the folder if missing, adopts an unheld one of that name, and records the link. */
    readonly link: (project: TicketProject) => Run<HarnessProjectRow>;
    /** Stops the folder's running sessions first; the folder, branches and commits stay. */
    readonly unlink: (invoyerProjectId: number) => Run<{ readonly stoppedSessions: number }>;
    /** One row per Invoyer project, plus linked ones Invoyer no longer lists. */
    readonly list: (invoyerProjects: ReadonlyArray<TicketProject>) => Run<HarnessProjectList>;
  }
>()("t3/harness/projects/ProjectFolders") {}

const failWith =
  (operation: string, reason: HarnessProjectErrorReason) => (cause: { readonly message: string }) =>
    new HarnessProjectError({ operation, reason, detail: cause.message });

export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaces = yield* ProjectWorkspaces;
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

  // Under the store lock when linking, so two links cannot be handed the same folder.
  const folderOf = Effect.fn("ProjectFolders.folderOf")(function* (
    state: State,
    project: TicketProject,
  ) {
    const own = state.links.find((link) => link.invoyerProjectId === project.id);
    if (own !== undefined) return own.folder;
    const slug = projectSlug(project.name);
    if (slug === "") {
      return yield* new HarnessProjectError({
        operation: "link",
        reason: "invalid",
        detail: `"${project.name}" gives no folder name.`,
      });
    }
    const root = rootOf(state);
    const onDisk = yield* fileSystem.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
    // macOS folders are case-insensitive: "Kasdar" on disk takes "kasdar".
    const held = new Set(
      state.links
        .filter((link) => path.dirname(link.folder) === root)
        .map((link) => path.basename(link.folder).toLowerCase()),
    );
    // An existing folder named exactly the slug is adopted (owner, 2026-12-19) unless another
    // project holds it; files and symlinks leading elsewhere still clash.
    const existing = onDisk.find((name) => name.toLowerCase() === slug);
    if (existing !== undefined && !held.has(slug) && (yield* isPlainFolder(root, existing))) {
      return path.join(root, existing);
    }
    const taken = new Set([...onDisk.map((name) => name.toLowerCase()), ...held]);
    return path.join(
      root,
      pickFolderName(slug, (name) => taken.has(name)),
    );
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
    function* (project) {
      const folder = yield* store
        .update((state) =>
          Effect.gen(function* () {
            const folder = yield* folderOf(state, project);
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
      yield* workspaces
        .ensureProject({ folder, title: project.name })
        .pipe(Effect.mapError(failWith("link", "unexpected")));
      return {
        invoyerProjectId: project.id,
        name: project.name,
        folder,
        linked: true,
        runningSessions: yield* running(folder),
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
      const known = new Set(invoyerProjects.map((project) => project.id));
      const orphans = state.links
        .filter((link) => link.linked && !known.has(link.invoyerProjectId))
        .map((link) => ({ id: link.invoyerProjectId, name: link.name }));
      const projects = yield* Effect.forEach([...invoyerProjects, ...orphans], (project) =>
        Effect.gen(function* () {
          const linked = state.links.find(
            (link) => link.invoyerProjectId === project.id && link.linked,
          );
          if (linked === undefined) {
            const folder = yield* folderOf(state, project).pipe(Effect.orElseSucceed(() => ""));
            return {
              invoyerProjectId: project.id,
              name: project.name,
              folder,
              linked: false,
              runningSessions: 0,
            };
          }
          return {
            invoyerProjectId: project.id,
            name: project.name,
            folder: linked.folder,
            linked: true,
            runningSessions: yield* running(linked.folder),
          };
        }),
      );
      return { root: rootOf(state), projects };
    },
  );

  return ProjectFolders.of({ root, setRoot, folderFor, link, unlink, list });
});

export const layer = Layer.effect(ProjectFolders, make);
