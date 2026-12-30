import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Preferences } from "../persistence/mobile-preferences";
import { createKeptDrafts, KEPT_DRAFTS_MAX } from "./keptDrafts";

type QuestionDrafts = NonNullable<Preferences["questionDrafts"]>;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The phone's stored preferences, as another start of the app finds them. */
function startApp(stored: { preferences: Preferences; saves: number }) {
  const registry = AtomRegistry.make();
  const preferencesAtom = Atom.make(AsyncResult.success(stored.preferences)).pipe(Atom.keepAlive);
  const drafts = createKeptDrafts(
    "questionDrafts",
    {
      preferencesAtom,
      savePreferences: {
        label: "save",
        run: (_, update) =>
          Effect.sync(() => {
            stored.saves += 1;
            stored.preferences = { ...stored.preferences, ...(update as Preferences) };
            return stored.preferences;
          }),
      },
    },
    registry,
  );
  return {
    read: () => registry.get(drafts),
    write: (next: QuestionDrafts) => registry.set(drafts, next),
  };
}

it("still has the owner's half-given answers after the app was closed", async () => {
  const stored = { preferences: {}, saves: 0 };
  const first = startApp(stored);
  expect(first.read()).toEqual({});
  const answers = { colour: { selectedOptionValues: ["Red"] }, place: { customAnswer: "In the" } };
  first.write({ request: { colour: answers.colour } });
  first.write({ request: answers });
  expect(first.read()).toEqual({ request: answers });
  await vi.runAllTimersAsync();
  // Every letter is a change; they are written down together.
  expect(stored.saves).toBe(1);

  expect(startApp(stored).read()).toEqual({ request: answers });
});

it("keeps only the newest questions", async () => {
  const stored = { preferences: {}, saves: 0 };
  const { write } = startApp(stored);
  write(
    Object.fromEntries(
      Array.from({ length: KEPT_DRAFTS_MAX + 1 }, (_, index) => [
        `request ${index}`,
        { colour: { customAnswer: "x" } },
      ]),
    ),
  );
  await vi.runAllTimersAsync();
  const kept = Object.keys(startApp(stored).read());
  expect(kept).toHaveLength(KEPT_DRAFTS_MAX);
  expect(kept).not.toContain("request 0");
});
