import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessLiveComputer } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { Computer } from "./computers.ts";

type Choice = HarnessLiveComputer | null;

/** The one computer for live work, as every server has to know it. */
export interface LiveComputerStand {
  /** Undefined until this app's own server told it. */
  readonly chosen: Choice | undefined;
  /** Not connected now; they get it as soon as they are back. */
  readonly later: ReadonlyArray<Computer>;
  /** Connected, but with another choice, and nobody is about to change it. */
  readonly differs: ReadonlyArray<Computer>;
}

const same = (a: Choice, b: Choice) =>
  a === b || (a?.environmentId === b?.environmentId && a?.name === b?.name);

/**
 * The owner chooses it once, in the app of one computer, and every server needs it. That app keeps
 * who still lacks it, and hands on what its own server has by then: so two apps never write an
 * old choice against a new one.
 */
export function createLiveComputerAtoms(from: {
  /** The server whose choice counts in this app. */
  readonly homeAtom: Atom.Atom<EnvironmentId | null>;
  readonly computersAtom: Atom.Atom<ReadonlyArray<Computer>>;
  /** What a server has; undefined until it was read. */
  readonly choiceAtom: (environmentId: EnvironmentId) => Atom.Atom<Choice | undefined>;
  /** Who still lacks the choice. Outlives the app: a computer can be off for days. */
  readonly owedAtom: Atom.Writable<ReadonlyArray<EnvironmentId>>;
  /** Whether it was saved. */
  readonly save: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    value: Choice,
  ) => Promise<boolean>;
}) {
  const standAtom = Atom.make((get): LiveComputerStand => {
    const home = get(from.homeAtom);
    const chosen = home === null ? undefined : get(from.choiceAtom(home));
    if (chosen === undefined) return { chosen, later: [], differs: [] };
    const owed = get(from.owedAtom);
    const others = get(from.computersAtom).filter(({ environmentId }) => environmentId !== home);
    return {
      chosen,
      later: others.filter(
        ({ connected, environmentId }) => !connected && owed.includes(environmentId),
      ),
      differs: others.filter(({ connected, environmentId }) => {
        if (!connected || owed.includes(environmentId)) return false;
        const theirs = get(from.choiceAtom(environmentId));
        return theirs !== undefined && !same(theirs, chosen);
      }),
    };
  }).pipe(Atom.withLabel("harness:live-computer"));

  /** Those that can be written now, with whether they have it already. */
  const dueAtom = Atom.make((get) => {
    const { chosen } = get(standAtom);
    if (chosen === undefined) return [];
    const owed = get(from.owedAtom);
    return get(from.computersAtom).flatMap(({ connected, environmentId }) => {
      if (!connected || !owed.includes(environmentId)) return [];
      const theirs = get(from.choiceAtom(environmentId));
      return theirs === undefined ? [] : [{ environmentId, chosen, has: same(theirs, chosen) }];
    });
  }).pipe(Atom.withLabel("harness:live-computer:due"));

  const owe = (
    registry: AtomRegistry.AtomRegistry,
    change: (owed: ReadonlyArray<EnvironmentId>) => ReadonlyArray<EnvironmentId>,
  ) => registry.set(from.owedAtom, change(registry.get(from.owedAtom)));
  const drop = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
    owe(registry, (owed) => owed.filter((id) => id !== environmentId));

  return {
    standAtom,
    /** Saves the choice on this app's server; the others follow from there. */
    choose: async (registry: AtomRegistry.AtomRegistry, value: Choice): Promise<boolean> => {
      const home = registry.get(from.homeAtom);
      if (home === null || !(await from.save(registry, home, value))) return false;
      owe(registry, () =>
        registry
          .get(from.computersAtom)
          .flatMap(({ environmentId }) => (environmentId === home ? [] : [environmentId])),
      );
      return true;
    },
    /** Hands the choice on to one computer that has another. */
    share: (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId): void =>
      owe(registry, (owed) => [...owed.filter((id) => id !== environmentId), environmentId]),
    /** Hands it on for as long as the app runs. */
    start: (registry: AtomRegistry.AtomRegistry): (() => void) => {
      /** What each was last given, while it still lacks it: once is enough. */
      const given = new Map<EnvironmentId, Choice>();
      const isGiven = (environmentId: EnvironmentId, value: Choice) =>
        given.has(environmentId) && same(given.get(environmentId)!, value);
      return registry.subscribe(
        dueAtom,
        (due) => {
          for (const environmentId of given.keys()) {
            if (!due.some((entry) => entry.environmentId === environmentId)) {
              given.delete(environmentId);
            }
          }
          for (const { chosen, environmentId, has } of due) {
            if (has) {
              drop(registry, environmentId);
              continue;
            }
            if (isGiven(environmentId, chosen)) continue;
            given.set(environmentId, chosen);
            void from.save(registry, environmentId, chosen).then((saved) => {
              // Refused: it shows as different, and the owner can hand it on again.
              if (!saved && isGiven(environmentId, chosen)) drop(registry, environmentId);
            });
          }
        },
        { immediate: true },
      );
    },
  };
}
