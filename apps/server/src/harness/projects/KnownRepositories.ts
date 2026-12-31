import type { HarnessProjectRepository } from "@t3tools/contracts/harnessProjects";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { type FolderGivenBy, ITSELF, layerKnown } from "../../workspace/knownRepositories.ts";
import { foundFolders } from "../../workspace/WorkspaceFolders.ts";
import { plainRepository } from "../gate/gitPush.ts";
import { named } from "../tests/spelledOut.ts";
import { type HarnessStateError, jsonState } from "../units/jsonState.ts";

// The repositories of each project's folder that count. Those that are there when the owner gives
// the project that folder do. A later one can be an agent's, and waits for the owner. No look makes
// a list, for an agent can cause one, and no start does, except the very first one with lists: the
// projects from before get theirs then, and the kept book says that it was done.

const SCAN = "10 seconds";

const Lists = Schema.Array(
  Schema.Struct({ root: Schema.String, names: Schema.Array(Schema.String) }),
);

/** What is read while there is no book yet; this very array, as an empty book is one that was made. */
const NO_BOOK: typeof Lists.Type = [];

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
    /** The owner gives a project this folder: makes its list, when it has none, of what is there. */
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
  const store = yield* jsonState("harness-known-repositories.json", Lists, NO_BOOK);
  const kept = yield* store.read.pipe(
    Effect.catch((error) =>
      Effect.logError("The projects' repositories could not be read", { error }).pipe(
        Effect.as(null),
      ),
    ),
  );
  /** Null when it can't be read: then none counts, and no new list is made. */
  const book =
    kept === null
      ? null
      : new Map(
          kept.map(({ root, names }): [string, ReadonlySet<string>] => [root, new Set(names)]),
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
  /** What lies in the folder now, or null when it could not be looked through. */
  const lookThrough = Effect.fn("KnownRepositories.lookThrough")(function* (folder: string) {
    const all = Option.getOrNull(yield* found(folder).pipe(Effect.timeoutOption(SCAN)));
    if (all === null)
      yield* Effect.logWarning("A project's folder could not be looked through", { folder });
    return all;
  });
  const begin = Effect.fn("KnownRepositories.begin")(function* (
    folder: string,
    by: FolderGivenBy = "owner",
  ) {
    if (book === null) return;
    const all = by === "other" ? null : yield* lookThrough(folder);
    const root =
      all?.realRoot ??
      (yield* fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder))));
    // The owner picked this very folder; what lies deeper in it may be anyone's.
    const names = (all?.folders ?? []).flatMap(({ nameThere, path: at }) =>
      nameThere === ITSELF || plainRepository(at).runs === null ? [nameThere] : [],
    );
    const isCloned = by === "ownersClone" && names.includes(ITSELF);
    if (book.has(root) && !isCloned) return;
    yield* change(root, (before) =>
      before === undefined ? names : isCloned ? [...new Set([...before, ITSELF])] : before,
    ).pipe(notKept);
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
  if (kept === NO_BOOK) {
    yield* Effect.gen(function* () {
      const projects = yield* (yield* ProjectStoreV2).list();
      const all = yield* Effect.forEach(
        projects,
        ({ workspaceRoot }) => lookThrough(workspaceRoot),
        { concurrency: 4 },
      );
      const lists = new Map(
        all.flatMap((one) =>
          one === null ? [] : [[one.realRoot, one.folders.map(({ nameThere }) => nameThere)]],
        ),
      );
      // Kept without any project, too: whatever comes later has its list from the start.
      yield* store.update(() =>
        Effect.succeed([undefined, [...lists].map(([root, names]) => ({ root, names }))]),
      );
      for (const [root, names] of lists) book?.set(root, new Set(names));
    }).pipe(
      Effect.catch((error) =>
        Effect.logError("The projects' first lists of repositories were not made", { error }),
      ),
    );
  }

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
