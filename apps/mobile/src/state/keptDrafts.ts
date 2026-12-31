import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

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
  const save = (drafts: Drafts) =>
    runAtomCommand(registry, preferences.savePreferences, {
      [key]: Object.fromEntries(Object.entries(drafts).slice(-KEPT_DRAFTS_MAX)),
    });
  const atom = Atom.writable(
    (get): Drafts =>
      get(changedAtom) ??
      AsyncResult.getOrElse(get(preferences.preferencesAtom), () => null)?.[key] ??
      none,
    (context, drafts: Drafts) => {
      context.set(changedAtom, drafts);
      clearTimeout(timer);
      timer = setTimeout(() => void save(drafts), SAVE_AFTER_MS);
    },
  ).pipe(Atom.keepAlive, Atom.withLabel(`mobile:${key}`));
  return {
    atom,
    /** Forgets drafts at once, also in the store. */
    clear: async (isGone: (draftKey: string) => boolean): Promise<void> => {
      // Before the store was read nobody knows what it holds. One that can't be read stays as it is.
      const isRead = await Effect.runPromise(
        AtomRegistry.getResult(registry, preferences.preferencesAtom).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      );
      const before = Object.entries(registry.get(atom));
      const left = before.filter(([draftKey]) => !isGone(draftKey));
      if (left.length === before.length) return;
      clearTimeout(timer);
      const drafts = Object.fromEntries(left) as Drafts;
      registry.set(changedAtom, drafts);
      if (isRead) await save(drafts);
    },
  };
}
