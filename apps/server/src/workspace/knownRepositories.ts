import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** The name of a project's folder that is a repository itself. */
export const ITSELF = ".";

export type FolderGivenBy = "owner" | "ownersClone" | "other";

export interface KnownRepositories {
  /** Of the repositories found in the project at `root`, by their names in it, those that count. */
  readonly in: (root: string, found: ReadonlyArray<string>) => ReadonlySet<string>;
  /**
   * Makes the project's list, when it has none yet: of what its folder holds when the owner gives
   * it that folder, and an empty one when anyone else does. The repository that the server cloned
   * into the folder for the owner joins an older list, too.
   */
  readonly begin: (folder: string, by: FolderGivenBy) => Effect.Effect<void>;
}

/**
 * Agents work in a project's folder and can make a repository there, so Resolver keeps a list of
 * those that count. One for the process and no service: a caller of the scan that nobody gave the
 * list to would take every repository. Without Resolver, as in the CLI, all count.
 */
let current: KnownRepositories | null = null;

/** Those of the found that count. A look never makes a list: an agent's call can cause one. */
export const knownAmong = (root: string, found: ReadonlyArray<string>): ReadonlySet<string> =>
  current?.in(root, found) ?? new Set(found);

/** Who gives a project its folder. Whoever does not say is someone else than the owner. */
export const GivenBy = Context.Reference<FolderGivenBy>("t3/workspace/knownRepositories/GivenBy", {
  defaultValue: () => "other",
});

/** For every folder a project gets, at once: no later look or start makes a list of what is there by then. */
export const beginList = (folder: string): Effect.Effect<void> =>
  Effect.flatMap(GivenBy, (by) => current?.begin(folder, by) ?? Effect.void);

export const layerKnown = (known: KnownRepositories) =>
  Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.sync(() => {
        const before = current;
        current = known;
        return before;
      }),
      (before) => Effect.sync(() => void (current = before)),
    ),
  );
