// oxlint-disable-next-line effecttsgo/node-builtin-import -- one look at an inode: `knownAmong` answers at once.
import * as NodeFS from "node:fs";

import type { HarnessProjectRepository } from "@t3tools/contracts/harnessProjects";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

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

const List = Schema.Struct({
  root: Schema.String,
  names: Schema.Array(Schema.String),
  /** Which one each name means, see `markOf`. Lists from before get it at the next start. */
  marks: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const Lists = Schema.Array(List);
/** The known names of one project, each with its mark. */
type Known = ReadonlyMap<string, string | undefined>;
const NONE: Known = new Map();
const knownIn = ({ names, marks }: typeof List.Type): Known =>
  new Map(names.map((name) => [name, marks?.[name]]));
const listOf = (root: string, known: Known): typeof List.Type => ({
  root,
  names: [...known.keys()],
  marks: Object.fromEntries(
    [...known].flatMap(([name, mark]) => (mark === undefined ? [] : [[name, mark]])),
  ),
});

/**
 * What tells a repository from a later one of its name: its `.git`, which git never replaces.
 * Undefined when there is none, null when that can't be seen.
 */
const markOf = (folder: string): string | null | undefined => {
  try {
    const entry = NodeFS.lstatSync(`${folder}/.git`, { bigint: true, throwIfNoEntry: false });
    return entry && `${entry.ino}.${entry.birthtimeNs}`;
  } catch {
    return null;
  }
};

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

const refuseRuns = (name: string, runs: string) =>
  new RepositoryRefused({
    detail: `${name} has something of its own in its .git folder that could run programs: ${named(runs)}. Remove it first.`,
  });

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
    kept === null ? null : new Map(kept.map((list): [string, Known] => [list.root, knownIn(list)]));
  /** One is added at a time: until it is kept, the book holds a name that may come off again. */
  const adding = yield* Semaphore.make(1);
  /** Keeps what `edit` makes of the project's list; undefined is none yet. */
  const change = (root: string, edit: (known: Known | undefined) => Known) =>
    store
      .update((lists) => {
        const list = lists.find((one) => one.root === root);
        const known = edit(list && knownIn(list));
        const others = lists.filter((one) => one.root !== root);
        return Effect.succeed([known, [...others, listOf(root, known)]] as const);
      })
      .pipe(Effect.tap((known) => Effect.sync(() => void book?.set(root, known))));
  const markIn = (root: string, name: string) => markOf(path.join(root, name));
  /** A name counts while what lies there is the one that was meant. */
  const inRoot = (root: string, names: ReadonlyArray<string>): ReadonlySet<string> => {
    const known = book?.get(root) ?? NONE;
    return new Set(
      names.filter((name) => {
        const mark = known.get(name);
        return known.has(name) && (mark === undefined || mark === markIn(root, name));
      }),
    );
  };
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
    const known: Known = new Map(
      (all?.folders ?? []).flatMap(({ nameThere, path: at }) =>
        nameThere === ITSELF || plainRepository(at).runs === null
          ? [[nameThere, markOf(at) ?? undefined]]
          : [],
      ),
    );
    const isCloned = by === "ownersClone" && known.has(ITSELF);
    if (book.has(root) && !isCloned) return;
    yield* change(root, (before) =>
      before === undefined
        ? known
        : isCloned
          ? new Map([...before, [ITSELF, known.get(ITSELF)]])
          : before,
    ).pipe(notKept);
  });
  /** Takes off what is gone from the folder or another one by now, and marks what has no mark yet. */
  const dropGone = Effect.fn("KnownRepositories.dropGone")(function* (root: string) {
    // With the folder itself away, as on a disk that is not mounted, nothing is known to be gone.
    if (!(yield* fileSystem.exists(root).pipe(Effect.orElseSucceed(() => false)))) return;
    const before = book?.get(root) ?? NONE;
    const now: Known = new Map(
      [...before].flatMap(([name, mark]) => {
        const there = markIn(root, name);
        if (there === null) return [[name, mark]];
        return there === undefined || (mark !== undefined && mark !== there) ? [] : [[name, there]];
      }),
    );
    if (now.size === before.size && [...now].every(([name, mark]) => before.get(name) === mark))
      return;
    yield* change(root, () => now).pipe(notKept);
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
          one === null
            ? []
            : [
                [
                  one.realRoot,
                  new Map(
                    one.folders.map(({ nameThere, path: at }): [string, string | undefined] => [
                      nameThere,
                      markOf(at) ?? undefined,
                    ]),
                  ),
                ],
              ],
        ),
      );
      // Kept without any project, too: whatever comes later has its list from the start.
      yield* store.update(() =>
        Effect.succeed([undefined, [...lists].map(([root, known]) => listOf(root, known))]),
      );
      for (const [root, known] of lists) book?.set(root, known);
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
    const names = inRoot(
      all.realRoot,
      named.map(({ name }) => name),
    );
    return named
      .map((entry): HarnessProjectRepository => ({ ...entry, known: names.has(entry.name) }))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  });

  return KnownRepositories.of({
    begin,
    list: Effect.fn("KnownRepositories.list")(function* (folder) {
      const all = yield* found(folder);
      // While one is added this can wait for the next look.
      if (all !== null) yield* adding.withPermitsIfAvailable(1)(dropGone(all.realRoot));
      return yield* listed(folder);
    }),
    add: Effect.fn("KnownRepositories.add")(
      function* (folder, shown, endIdleChats) {
        const changed = new RepositoryRefused({
          detail: `${shown.name} changed since it was shown to you. Look again.`,
        });
        const look = Effect.gen(function* () {
          const now = (yield* listed(folder)).find(({ name }) => name === shown.name);
          return now === undefined || now.folder !== shown.folder || now.remote !== shown.remote
            ? yield* changed
            : now;
        });
        // From here on the server's own git works in it.
        const isPlain = Effect.suspend(() => {
          const { runs } = plainRepository(shown.folder);
          return runs === null ? Effect.void : refuseRuns(shown.name, runs);
        });
        if ((yield* look).known) return;
        yield* isPlain;
        const all = yield* found(folder);
        if (all === null || book === null) {
          return yield* new RepositoryRefused({ detail: NOT_KEPT });
        }
        const mark = markIn(all.realRoot, shown.name);
        if (typeof mark !== "string") return yield* changed;
        const before = book.get(all.realRoot) ?? NONE;
        book.set(all.realRoot, new Map([...before, [shown.name, mark]]));
        yield* endIdleChats.pipe(
          Effect.filterOrFail(
            (areIdle) => areIdle,
            () => new RepositoryRefused({ detail: AT_WORK }),
          ),
          // Until now a program of theirs could write in it, or put another in its place.
          Effect.andThen(look),
          Effect.flatMap(({ known }) => (known ? isPlain : changed)),
          Effect.andThen(
            change(all.realRoot, (known = NONE) => new Map([...known, [shown.name, mark]])),
          ),
          Effect.onError(() => Effect.sync(() => void book.set(all.realRoot, before))),
        );
      },
      adding.withPermits(1),
      Effect.uninterruptible,
    ),
  });
});

export const layer = Layer.effect(KnownRepositories, make);
