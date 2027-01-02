import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { createMobilePreferencesState } from "./preferences";

/** The key of the list over all tickets. */
export const ALL_TICKETS = "all";
/** Tickets come and go; the remembered lists do not grow with them for ever. */
export const FOLDS_MAX = 100;

/** What the owner folded or opened, also after the app was closed. */
export function createStatusFolds(
  preferences: Pick<
    ReturnType<typeof createMobilePreferencesState>,
    "preferencesAtom" | "savePreferences"
  >,
  registry: AtomRegistry.AtomRegistry,
) {
  return {
    /**
     * Whether a list shows only its first line: null until the owner folds or opens it. By
     * `threadKey`, or `ALL_TICKETS`.
     */
    statusFoldedAtom: Atom.family((key: string) =>
      Atom.make((get): boolean | null => {
        const known = AsyncResult.getOrElse(get(preferences.preferencesAtom), () => null);
        return known?.statusListFolds?.[key] ?? null;
      }).pipe(Atom.withLabel(`mobile:harness:status-folded:${key}`)),
    ),
    setStatusFolded: (key: string, folded: boolean) =>
      runAtomCommand(registry, preferences.savePreferences, {
        transform: ({ statusListFolds: { [key]: _before, ...others } = {} }) => {
          // The list touched last stands last, so that the oldest go first.
          const folds = [...Object.entries(others), [key, folded] as const];
          const isAll = ([list]: (typeof folds)[number]) => list === ALL_TICKETS;
          return {
            statusListFolds: Object.fromEntries([
              ...folds.filter(isAll),
              ...folds.filter((fold) => !isAll(fold)).slice(-FOLDS_MAX),
            ]),
          };
        },
      }),
  };
}
