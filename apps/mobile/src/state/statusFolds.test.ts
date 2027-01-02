import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it } from "vite-plus/test";

import type { Preferences } from "../persistence/mobile-preferences";
import { ALL_TICKETS, createStatusFolds, FOLDS_MAX } from "./statusFolds";

/** The phone's stored preferences, as another start of the app finds them. */
function startApp(stored: { preferences: Preferences }) {
  const registry = AtomRegistry.make();
  const preferencesAtom = Atom.make(AsyncResult.success(stored.preferences)).pipe(Atom.keepAlive);
  const folds = createStatusFolds(
    {
      preferencesAtom,
      savePreferences: {
        label: "save",
        run: (_, update) =>
          Effect.sync(() => {
            const patch =
              "transform" in update
                ? update.transform(stored.preferences)
                : (update as Preferences);
            stored.preferences = { ...stored.preferences, ...patch };
            registry.set(preferencesAtom, AsyncResult.success(stored.preferences));
            return stored.preferences;
          }),
      },
    },
    registry,
  );
  return { ...folds, isFolded: (key: string) => registry.get(folds.statusFoldedAtom(key)) };
}

it("remembers what the owner folded or opened after the app was closed", async () => {
  const stored = { preferences: {} };
  const first = startApp(stored);
  expect(first.isFolded(ALL_TICKETS)).toBeNull();
  await first.setStatusFolded(ALL_TICKETS, true);
  await first.setStatusFolded("chat", false);
  expect(first.isFolded(ALL_TICKETS)).toBe(true);

  const later = startApp(stored);
  expect(later.isFolded(ALL_TICKETS)).toBe(true);
  expect(later.isFolded("chat")).toBe(false);
});

it("forgets the chats that were touched longest ago, never the list over all tickets", async () => {
  const stored = { preferences: {} };
  const { isFolded, setStatusFolded } = startApp(stored);
  await setStatusFolded(ALL_TICKETS, true);
  await setStatusFolded("old", true);
  await setStatusFolded("used", true);
  await setStatusFolded("old", false);
  for (let index = 2; index <= FOLDS_MAX; index += 1) await setStatusFolded(`list ${index}`, true);
  expect(isFolded("used")).toBeNull();
  expect(isFolded("old")).toBe(false);
  expect(isFolded(ALL_TICKETS)).toBe(true);
});
