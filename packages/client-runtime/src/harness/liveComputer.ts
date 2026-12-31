import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessLiveComputer, HarnessNamedComputer } from "@t3tools/contracts/settings";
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

const sameName = (a: HarnessNamedComputer, b: HarnessNamedComputer) =>
  a.environmentId === b.environmentId && a.name === b.name;
const same = (a: Choice, b: Choice) =>
  a === b ||
  (a !== null &&
    b !== null &&
    sameName(a, b) &&
    a.takesFrom.length === b.takesFrom.length &&
    a.takesFrom.every((one) => b.takesFrom.some((other) => sameName(one, other))));

const named = ({ environmentId, name }: HarnessNamedComputer): HarnessNamedComputer => ({
  environmentId,
  name,
});

/** What naming a computer for live work saves: it takes the tickets of the owner's others that are there now. */
export const liveComputerOf = (
  computer: HarnessNamedComputer,
  computers: ReadonlyArray<Computer>,
): HarnessLiveComputer => ({
  ...named(computer),
  takesFrom: computers.flatMap((other) =>
    other.connected && other.isOwn === true && other.environmentId !== computer.environmentId
      ? [named(other)]
      : [],
  ),
});

/** Whether the computer for live work takes the tickets of that one; its own it always does. */
export const takesFrom = (live: HarnessLiveComputer, environmentId: EnvironmentId): boolean =>
  live.environmentId === environmentId ||
  live.takesFrom.some((computer) => computer.environmentId === environmentId);

/** The same computer for live work, which takes the tickets of `computer` too, or no longer. */
export const allowing = (
  live: HarnessLiveComputer,
  computer: HarnessNamedComputer,
  allowed: boolean,
): HarnessLiveComputer => ({
  ...live,
  takesFrom: [
    ...live.takesFrom.filter(({ environmentId }) => environmentId !== computer.environmentId),
    ...(allowed ? [named(computer)] : []),
  ],
});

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
  /** Every computer this app is paired with, one that is switched off too; null until it was read. */
  readonly pairedAtom: Atom.Atom<ReadonlySet<EnvironmentId> | null>;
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
    const others = get(from.computersAtom).filter(
      ({ environmentId, isOwn }) => environmentId !== home && isOwn !== false,
    );
    return {
      chosen,
      later: others.filter(
        ({ connected, environmentId }) => !connected && owed.includes(environmentId),
      ),
      differs: others.filter(({ connected, environmentId, isOwn }) => {
        if (!connected || isOwn !== true || owed.includes(environmentId)) return false;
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
    return get(from.computersAtom).flatMap(({ connected, environmentId, isOwn }) => {
      if (!connected || isOwn !== true || !owed.includes(environmentId)) return [];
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

  /** Saves the choice on this app's server; the others follow from there. */
  const choose = async (registry: AtomRegistry.AtomRegistry, value: Choice): Promise<boolean> => {
    const home = registry.get(from.homeAtom);
    if (home === null || !(await from.save(registry, home, value))) return false;
    owe(registry, () =>
      registry
        .get(from.computersAtom)
        .flatMap(({ environmentId, isOwn }) =>
          environmentId === home || isOwn === false ? [] : [environmentId],
        ),
    );
    return true;
  };

  return {
    standAtom,
    choose,
    /**
     * Takes a computer that this app is no longer paired with off the list, for as long as the app
     * runs. A server names its own id when it is paired, so the owner's word for one must not pass
     * to whoever comes under that id next. Only for the app that carries the live steps.
     */
    forgetRemoved: (registry: AtomRegistry.AtomRegistry): (() => void) => {
      const removed = new Set<EnvironmentId>();
      let paired: ReadonlySet<EnvironmentId> | null = null;
      let isSaving = false;
      const forget = () => {
        const { chosen } = registry.get(standAtom);
        if (isSaving || chosen == null || chosen.environmentId !== registry.get(from.homeAtom))
          return;
        const kept = chosen.takesFrom.filter(({ environmentId }) => !removed.has(environmentId));
        if (kept.length === chosen.takesFrom.length) return removed.clear();
        const taken = [...removed];
        isSaving = true;
        void choose(registry, { ...chosen, takesFrom: kept }).then((saved) => {
          isSaving = false;
          if (!saved) return;
          for (const id of taken) removed.delete(id);
          if (removed.size > 0) forget();
        });
      };
      const stops = [
        registry.subscribe(
          from.pairedAtom,
          (now) => {
            if (now === null) return;
            for (const id of paired ?? []) if (!now.has(id)) removed.add(id);
            paired = now;
            forget();
          },
          { immediate: true },
        ),
        // Not saved while its server was away: once more when anything changes.
        registry.subscribe(standAtom, () => removed.size > 0 && forget()),
      ];
      return () => {
        for (const stop of stops) stop();
      };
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
