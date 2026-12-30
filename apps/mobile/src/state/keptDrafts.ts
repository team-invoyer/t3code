import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { Preferences } from "../persistence/mobile-preferences";
import type { createMobilePreferencesState } from "./preferences";

/** The preferences that hold what the owner tapped or typed and has not sent. */
type DraftKey = "questionDrafts" | "testRemarks";

/** A computer that never comes back never says that its questions are gone. */
export const KEPT_DRAFTS_MAX = 20;
const SAVE_AFTER_MS = 300;

/** Drafts by what they are about, the one changed last at the end, also after the app was closed. */
export function createKeptDrafts<Key extends DraftKey>(
  key: Key,
  preferences: Pick<
    ReturnType<typeof createMobilePreferencesState>,
    "preferencesAtom" | "savePreferences"
  >,
  registry: AtomRegistry.AtomRegistry,
) {
  type Drafts = NonNullable<Preferences[Key]>;
  const none = {} as Drafts;
  /** Null until something changes: what was stored counts. */
  const changedAtom = Atom.make<Drafts | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`mobile:${key}:changed`),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Atom.writable(
    (get): Drafts =>
      get(changedAtom) ??
      AsyncResult.getOrElse(get(preferences.preferencesAtom), () => null)?.[key] ??
      none,
    (context, drafts: Drafts) => {
      context.set(changedAtom, drafts);
      clearTimeout(timer);
      timer = setTimeout(() => {
        void runAtomCommand(registry, preferences.savePreferences, {
          [key]: Object.fromEntries(Object.entries(drafts).slice(-KEPT_DRAFTS_MAX)),
        });
      }, SAVE_AFTER_MS);
    },
  ).pipe(Atom.keepAlive, Atom.withLabel(`mobile:${key}`));
}
