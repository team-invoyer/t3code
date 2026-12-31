import type { HarnessProjectRepository } from "@t3tools/contracts/harnessProjects";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { layerKnown } from "../../workspace/knownRepositories.ts";
import { foundFolders } from "../../workspace/WorkspaceFolders.ts";
import { plainRepository } from "../gate/gitPush.ts";
import { named } from "../tests/spelledOut.ts";
import { type HarnessStateError, jsonState } from "../units/jsonState.ts";

// The repositories of each project's folder that count. Those that are there when the list is first
// made do: at the server's start, or when the owner makes the project. A later one can be an
// agent's, and waits for the owner. No look makes a list, for an agent can cause one.

const SCAN = "10 seconds";

const Lists = Schema.Array(
  Schema.Struct({ root: Schema.String, names: Schema.Array(Schema.String) }),
);

const NOT_KEPT =
  "The list of this project's repositories can't be read or kept. Nothing was added.";
const AT_WORK = "A chat of this project is at work. Add it when it is done.";

export class RepositoryRefused extends Schema.TaggedError<RepositoryRefused>()(
  "RepositoryRefused",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class KnownRepositories extends Context.Service<
  KnownRepositories,
  {
    /** Makes the project's list, when it has none, of what its folder holds: the owner's act. */
    readonly begin: (folder: string) => Effect.Effect<void>;
    /** For the owner: all that lie in the project's folder now, the new ones too. */
    readonly list: (folder: string) => Effect.Effect<ReadonlyArray<HarnessProjectRepository>>;
    /**
     * The owner adds a new one, when it still is what they were shown. `endIdleChats` runs once it
     * is on the list and before that is kept: a chat that started without it could still write its
     * git settings and marks. False, a chat is at work, takes it off again.
     */
    readonly add: <E>(
      folder: string,
      shown: Pick<HarnessProjectRepository, "name" | "folder" | "remote">,
      endIdleChats: Effect.Effect<boolean, E>,
    ) => Effect.Effect<void, RepositoryRefused | HarnessStateError | E>;
  }
>()("t3/harness/projects/KnownRepositories") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const store = yield* jsonState("harness-known-repositories.json", Lists, []);
  /** Null when it can't be read: then none counts, and no new list is made. */
  const book = yield* store.read.pipe(
    Effect.map((lists): Map<string, ReadonlySet<string>> | null => {
      return new Map(lists.map(({ root, names }) => [root, new Set(names)]));
    }),
    Effect.catch((error) =>
      Effect.logError("The projects' repositories could not be read", { error }).pipe(
        Effect.as(null),
      ),
    ),
  );
  /** Keeps what `edit` makes of the project's list; undefined is none yet. */
  const change = (
    root: string,
    edit: (names: ReadonlyArray<string> | undefined) => ReadonlyArray<string>,
  ) =>
    store
      .update((lists) => {
        const names = edit(lists.find((list) => list.root === root)?.names);
        const others = lists.filter((list) => list.root !== root);
        return Effect.succeed([new Set(names), [...others, { root, names }]] as const);
      })
      .pipe(Effect.tap((names) => Effect.sync(() => void book?.set(root, names))));

  const inRoot = (root: string): ReadonlySet<string> => book?.get(root) ?? new Set();
  const found = (folder: string) =>
    foundFolders(folder).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  const notKept = Effect.catch((error: HarnessStateError) =>
    Effect.logError("A project's repositories were not kept", { error }),
  );
  const begin = Effect.fn("KnownRepositories.begin")(function* (folder: string) {
    if (book === null) return;
    const all = Option.getOrNull(yield* found(folder).pipe(Effect.timeoutOption(SCAN)));
    if (all === null) {
      yield* Effect.logWarning("A project's folder could not be looked through", { folder });
    } else if (!book.has(all.realRoot)) {
      const names = all.folders.map(({ nameThere }) => nameThere);
      yield* change(all.realRoot, (kept) => kept ?? names).pipe(notKept);
    }
  });
  /** Takes off what is gone from the folder, so that a later one of that name is new again. */
  const dropGone = Effect.fn("KnownRepositories.dropGone")(function* (root: string) {
    const isThere = (at: string) => fileSystem.exists(at).pipe(Effect.orElseSucceed(() => null));
    // With the folder itself away, as on a disk that is not mounted, nothing is known to be gone.
    if ((yield* isThere(root)) !== true) return;
    const gone = new Set(
      yield* Effect.filter(inRoot(root), (name) =>
        Effect.map(isThere(path.join(root, name, ".git")), (there) => there === false),
      ),
    );
    if (gone.size === 0) return;
    yield* change(root, (names = []) => names.filter((name) => !gone.has(name))).pipe(notKept);
  });
  yield* Layer.build(layerKnown({ in: inRoot, begin }));
  yield* Effect.forEach(book?.keys() ?? [], dropGone, { discard: true });
  const projects = yield* (yield* ProjectStoreV2)
    .list()
    .pipe(
      Effect.catch((error) =>
        Effect.logError("The projects could not be read", { error }).pipe(Effect.as([])),
      ),
    );
  yield* Effect.forEach(projects, ({ workspaceRoot }) => begin(workspaceRoot), {
    concurrency: 4,
    discard: true,
  });

  const listed = Effect.fn("KnownRepositories.listed")(function* (folder: string) {
    const all = yield* found(folder);
    if (all === null) return [];
    const named = all.folders.map((entry) => ({
      name: entry.nameThere,
      folder: entry.path,
      remote: plainRepository(entry.path).remote,
    }));
    const names = inRoot(all.realRoot);
    return named
      .map((entry): HarnessProjectRepository => ({ ...entry, known: names.has(entry.name) }))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  });

  return KnownRepositories.of({
    begin,
    list: Effect.fn("KnownRepositories.list")(function* (folder) {
      const all = yield* found(folder);
      if (all !== null) yield* dropGone(all.realRoot);
      return yield* listed(folder);
    }),
    add: Effect.fn("KnownRepositories.add")(function* (folder, shown, endIdleChats) {
      const now = (yield* listed(folder)).find(({ name }) => name === shown.name);
      if (now === undefined || now.folder !== shown.folder || now.remote !== shown.remote) {
        return yield* new RepositoryRefused({
          detail: `${shown.name} changed since it was shown to you. Look again.`,
        });
      }
      if (now.known) return;
      // From here on the server's own git works in it.
      const { runs } = plainRepository(now.folder);
      if (runs !== null) {
        return yield* new RepositoryRefused({
          detail: `${now.name} has something of its own in its .git folder that could run programs: ${named(runs)}. Remove it first.`,
        });
      }
      const all = yield* found(folder);
      if (all === null || book === null) {
        return yield* new RepositoryRefused({ detail: NOT_KEPT });
      }
      const before = inRoot(all.realRoot);
      book.set(all.realRoot, new Set([...before, now.name]));
      yield* endIdleChats.pipe(
        Effect.filterOrFail(
          (areIdle) => areIdle,
          () => new RepositoryRefused({ detail: AT_WORK }),
        ),
        Effect.andThen(change(all.realRoot, (names = []) => [...names, now.name])),
        Effect.onError(() => Effect.sync(() => void book.set(all.realRoot, before))),
      );
    }, Effect.uninterruptible),
  });
});

export const layer = Layer.effect(KnownRepositories, make);
