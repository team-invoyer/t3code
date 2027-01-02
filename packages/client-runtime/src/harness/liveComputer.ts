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

/**
 * What naming a computer for live work saves. It takes nobody's tickets by itself: a server says
 * itself that it is the owner's, so each one gets on the list only by the owner's own press.
 */
export const liveComputerOf = (
  computer: HarnessNamedComputer,
  chosen: Choice,
): HarnessLiveComputer => ({
  ...named(computer),
  takesFrom: chosen?.environmentId === computer.environmentId ? chosen.takesFrom : [],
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

/** A choice that this app's own server has saved, and does not show yet. */
interface Made {
  readonly home: EnvironmentId;
  readonly value: Choice;
  /** What the server can still show from before. */
  readonly over: ReadonlyArray<Choice>;
}

/** What a computer was given last, while it is owed one. */
interface Given {
  readonly value: Choice;
  isSaved: boolean;
  /** It went away since: nobody knows what it has. */
  isCut: boolean;
}

/**
 * The owner chooses it once, in the app of one computer, and every server needs it. That app keeps
 * who still lacks it, and hands on what its own server has by then: so two apps never write an
 * old choice against a new one. What a server shows can be older than what it has.
 */
export function createLiveComputerAtoms(from: {
  /** This app's own server: no other one's word may be handed on. Null without one. */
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
  const madeAtom = Atom.make<Made | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("harness:live-computer:made"),
  );
  /** How many saves its own server has not answered yet. */
  const savingAtom = Atom.make(0).pipe(
    Atom.keepAlive,
    Atom.withLabel("harness:live-computer:saving"),
  );
  /** What this app's own server has; `isMade` while it still shows what it had before. */
  const homeChoiceAtom = Atom.make((get) => {
    const home = get(from.homeAtom);
    const shown = home === null ? undefined : get(from.choiceAtom(home));
    const made = get(madeAtom);
    const isMade =
      made !== null &&
      made.home === home &&
      (shown === undefined || made.over.some((older) => same(older, shown)));
    return { chosen: isMade ? made.value : shown, isMade };
  }).pipe(Atom.withLabel("harness:live-computer:home-choice"));

  const standAtom = Atom.make((get): LiveComputerStand => {
    const home = get(from.homeAtom);
    const { chosen } = get(homeChoiceAtom);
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

  /** Those that can be written now, with whether they show it already. */
  const dueAtom = Atom.make((get) => {
    const { chosen, isMade } = get(homeChoiceAtom);
    // Read here, so that they are looked at again once it has answered.
    const isSaving = get(savingAtom) > 0;
    if (chosen === undefined) return [];
    const owed = get(from.owedAtom);
    return get(from.computersAtom).flatMap(({ connected, environmentId, isOwn }) => {
      if (!connected || isOwn !== true || !owed.includes(environmentId)) return [];
      const theirs = get(from.choiceAtom(environmentId));
      return theirs === undefined
        ? []
        : [{ environmentId, chosen, isMade, isSaving, has: same(theirs, chosen) }];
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
    if (home === null) return false;
    const before = registry.get(from.choiceAtom(home));
    const owedBefore = registry.get(from.owedAtom);
    const count = (by: 1 | -1) => registry.set(savingAtom, registry.get(savingAtom) + by);
    count(1);
    // Before the answer: a reload loses that, but not who is owed what the server has by then.
    owe(registry, () =>
      registry
        .get(from.computersAtom)
        .flatMap(({ environmentId, isOwn }) =>
          environmentId === home || isOwn === false ? [] : [environmentId],
        ),
    );
    const saved = await from.save(registry, home, value).catch(() => false);
    if (!saved) {
      if (registry.get(savingAtom) === 1) {
        owe(registry, (owed) => owed.filter((id) => owedBefore.includes(id)));
      }
      count(-1);
      return false;
    }
    const last = registry.get(madeAtom);
    const over = [
      ...(last?.home === home ? [...last.over, last.value] : []),
      ...(before === undefined ? [] : [before]),
    ];
    registry.set(madeAtom, { home, value, over: over.filter((older) => !same(older, value)) });
    count(-1);
    return true;
  };

  return {
    standAtom,
    choose,
    /**
     * Takes every computer off the list that this app is not paired with, for as long as the app
     * runs. A server names its own id when it is paired, so the owner's word for one must not pass
     * to whoever comes under that id next. Only for the app that carries the live steps.
     */
    forgetRemoved: (registry: AtomRegistry.AtomRegistry): (() => void) => {
      let paired: ReadonlySet<EnvironmentId> | null = null;
      /** Those of them that were paired all the time since the list was in order. */
      let steady: ReadonlySet<EnvironmentId> | null = null;
      let isSaving = false;
      const forget = () => {
        const { chosen } = registry.get(standAtom);
        if (isSaving || paired === null || chosen === undefined) return;
        const home = registry.get(from.homeAtom);
        const takes = chosen?.environmentId === home ? chosen.takesFrom : [];
        const kept = takes.filter(
          ({ environmentId }) => environmentId === home || steady?.has(environmentId),
        );
        if (chosen === null || kept.length === takes.length) {
          steady = paired;
          return;
        }
        isSaving = true;
        void choose(registry, { ...chosen, takesFrom: kept }).then((saved) => {
          isSaving = false;
          if (saved) forget();
        });
      };
      const stops = [
        registry.subscribe(
          from.pairedAtom,
          (now) => {
            if (now === null) return;
            const before = steady;
            steady = before === null ? now : new Set([...now].filter((id) => before.has(id)));
            paired = now;
            forget();
          },
          { immediate: true },
        ),
        // The list is read later than the pairings, or was not saved while its server was away.
        registry.subscribe(standAtom, forget),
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
      const given = new Map<EnvironmentId, Given>();
      let isRunning = true;
      const give = (environmentId: EnvironmentId, value: Choice) => {
        const now: Given = { value, isSaved: false, isCut: false };
        given.set(environmentId, now);
        void from.save(registry, environmentId, value).then((saved) => {
          if (!isRunning || given.get(environmentId) !== now || now.isCut) return;
          // Refused: it shows as different, and the owner can hand it on again.
          if (!saved) return drop(registry, environmentId);
          now.isSaved = true;
          hand(registry.get(dueAtom));
        });
      };
      const hand = (due: ReadonlyArray<Atom.Type<typeof dueAtom>[number]>) => {
        if (due.some(({ isSaving }) => isSaving)) return;
        const owed = registry.get(from.owedAtom);
        for (const [environmentId, last] of given) {
          if (!owed.includes(environmentId)) given.delete(environmentId);
          else if (!due.some((entry) => entry.environmentId === environmentId)) last.isCut = true;
        }
        for (const { chosen, environmentId, has, isMade } of due) {
          const last = given.get(environmentId);
          const isGiven = last !== undefined && !last.isCut && same(last.value, chosen);
          if (has && (last === undefined || (isGiven && last.isSaved))) {
            // Through only once this app's own server shows what it is measured by.
            if (!isMade) drop(registry, environmentId);
          } else if (!isGiven) give(environmentId, chosen);
        }
      };
      const stops = [
        registry.subscribe(dueAtom, hand, { immediate: true }),
        // Once it shows, what the server says next counts, also what it said before.
        registry.subscribe(
          homeChoiceAtom,
          ({ isMade }) => {
            if (!isMade && registry.get(madeAtom) !== null) registry.set(madeAtom, null);
          },
          { immediate: true },
        ),
      ];
      return () => {
        isRunning = false;
        for (const stop of stops) stop();
      };
    },
  };
}
