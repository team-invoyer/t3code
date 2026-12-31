import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";

const OWED_KEY = "resolver:live-computer-owed:v1";
const Owed = Schema.Array(EnvironmentId);

function readOwed(): typeof Owed.Type {
  try {
    return getLocalStorageItem(OWED_KEY, Owed) ?? [];
  } catch {
    return [];
  }
}

export function keepOwed(owed: typeof Owed.Type): void {
  try {
    setLocalStorageItem(OWED_KEY, owed, Owed);
  } catch {
    // Then it is known only as long as the app runs.
  }
}

/** Who still lacks the choice of the computer for live work. */
export const owedAtom = Atom.make(readOwed()).pipe(
  Atom.keepAlive,
  Atom.withLabel("harness:live-computer:owed"),
);

/** Whoever comes under the id of a removed computer is owed nothing. */
export const dropOwed = (registry: AtomRegistry.AtomRegistry, removed: EnvironmentId): void =>
  registry.set(
    owedAtom,
    registry.get(owedAtom).filter((id) => id !== removed),
  );
