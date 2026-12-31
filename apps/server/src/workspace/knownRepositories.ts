import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** The name of a project's folder that is a repository itself. */
export const ITSELF = ".";

export interface KnownRepositories {
  /** Of the repositories in the project at `root`, by their names in it, those that count. */
  readonly in: (root: string) => ReadonlySet<string>;
  /** Makes the project's list of what its folder holds now, when it has none yet. */
  readonly begin: (folder: string) => Effect.Effect<void>;
}

/**
 * Agents work in a project's folder and can make a repository there, so Resolver keeps a list of
 * those that count. One for the process and no service: a caller of the scan that nobody gave the
 * list to would take every repository. Without Resolver, as in the CLI, all count.
 */
let current: KnownRepositories | null = null;

/** Those of the found that count. A look never makes a list: an agent's call can cause one. */
export const knownAmong = (root: string, found: ReadonlyArray<string>): ReadonlySet<string> =>
  current?.in(root) ?? new Set(found);

/** Only for what the owner does themself: they make a project, or give it another folder. */
export const beginList = (folder: string): Effect.Effect<void> =>
  Effect.suspend(() => current?.begin(folder) ?? Effect.void);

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
