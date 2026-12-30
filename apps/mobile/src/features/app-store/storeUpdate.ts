import * as Atom from "effect/reactivity/Atom";

/** Always null: Resolver is in no store, so none is asked and none is opened. */
export const storeUpdateAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:store-update"),
);

export function installStoreUpdateChecks(): () => void {
  return () => {};
}

export function openStorePage(): void {}
