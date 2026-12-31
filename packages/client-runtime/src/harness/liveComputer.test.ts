import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessLiveComputer } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import type { Computer } from "./computers.ts";
import { allowing, createLiveComputerAtoms, liveComputerOf, takesFrom } from "./liveComputer.ts";

const A = EnvironmentId.make("mac-a");
const B = EnvironmentId.make("mac-b");
const C = EnvironmentId.make("mac-c");
const NAMES = new Map([
  [A, "Mac A"],
  [B, "Mac B"],
  [C, "Mac C"],
]);
const LIVE: HarnessLiveComputer = { environmentId: A, name: "Mac A", takesFrom: [] };
const OTHER: HarnessLiveComputer = { environmentId: B, name: "Mac B", takesFrom: [] };

/** Three computers and what each server has; the app sits beside Mac A. */
function setup(off: ReadonlyArray<EnvironmentId> = [], refuses: ReadonlyArray<EnvironmentId> = []) {
  const registry = AtomRegistry.make();
  const computers = (away: ReadonlyArray<EnvironmentId>): ReadonlyArray<Computer> =>
    [A, B, C].map((id) => ({
      environmentId: id,
      name: NAMES.get(id)!,
      connected: !away.includes(id),
      isOwn: true,
    }));
  const computersAtom = Atom.make(computers(off)).pipe(Atom.keepAlive);
  const choice = Atom.family((_: EnvironmentId) =>
    Atom.make<HarnessLiveComputer | null | undefined>(null).pipe(Atom.keepAlive),
  );
  const owedAtom = Atom.make<ReadonlyArray<EnvironmentId>>([]).pipe(Atom.keepAlive);
  const pairedAtom = Atom.make<ReadonlySet<EnvironmentId> | null>(null).pipe(Atom.keepAlive);
  const saved: Array<string> = [];
  /** While set, a save on another computer is under way until it is called. */
  let arrive: Array<() => void> | null = null;
  const live = createLiveComputerAtoms({
    homeAtom: Atom.make((): EnvironmentId | null => A),
    computersAtom,
    choiceAtom: choice,
    owedAtom,
    pairedAtom,
    save: (_registry, environmentId, value) => {
      saved.push(`${environmentId} ${value?.name ?? "own"}`);
      const works = !refuses.includes(environmentId);
      const land = () => {
        if (works) registry.set(choice(environmentId), value);
        return works;
      };
      const held = environmentId === A ? null : arrive;
      return held === null
        ? Promise.resolve().then(land)
        : new Promise((resolve) => held.push(() => resolve(land())));
    },
  });
  const stops = [live.start(registry), live.forgetRemoved(registry)];
  return {
    live,
    registry,
    saved,
    hold: (): Array<() => void> => (arrive = []),
    owed: () => registry.get(owedAtom),
    paired: (...ids: ReadonlyArray<EnvironmentId>) => registry.set(pairedAtom, new Set(ids)),
    has: (id: EnvironmentId) => registry.get(choice(id)),
    set: (id: EnvironmentId, value: HarnessLiveComputer | null | undefined) =>
      registry.set(choice(id), value),
    away: (ids: ReadonlyArray<EnvironmentId>) => registry.set(computersAtom, computers(ids)),
    /** What this device may do on Mac C. */
    ownsC: (isOwn: Computer["isOwn"]) =>
      registry.set(
        computersAtom,
        computers([]).map((one) => (one.environmentId === C ? { ...one, isOwn } : one)),
      ),
    choose: (value: HarnessLiveComputer | null) => live.choose(registry, value),
    stand: () => {
      const { chosen, later, differs } = registry.get(live.standAtom);
      const names = (all: ReadonlyArray<Computer>) => all.map(({ name }) => name);
      return { chosen: chosen?.name ?? null, later: names(later), differs: names(differs) };
    },
    [Symbol.dispose]: () => {
      for (const stop of stops) stop();
      registry.dispose();
    },
  };
}

/** Lets every answer arrive that is on its way. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

describe("the computer for live work", () => {
  it("is saved here first, then on every other computer", async () => {
    using app = setup();
    expect(await app.choose(LIVE)).toBe(true);
    await settled();
    expect(app.saved).toEqual(["mac-a Mac A", "mac-b Mac A", "mac-c Mac A"]);
    expect(app.owed()).toEqual([]);
    expect(app.stand()).toEqual({ chosen: "Mac A", later: [], differs: [] });
    expect(await app.choose(null)).toBe(true);
    await settled();
    expect([A, B, C].map(app.has)).toEqual([null, null, null]);
  });

  it("reaches one that is off as soon as it is back, with what is chosen by then", async () => {
    using app = setup([C]);
    await app.choose(LIVE);
    await settled();
    expect(app.stand()).toEqual({ chosen: "Mac A", later: ["Mac C"], differs: [] });
    expect(app.owed()).toEqual([C]);
    // Chosen anew in another computer's app, which wrote it here too.
    app.set(A, OTHER);
    app.set(B, OTHER);
    app.away([]);
    await settled();
    expect(app.saved.slice(2)).toEqual(["mac-c Mac B"]);
    expect(app.owed()).toEqual([]);
    expect(app.stand()).toEqual({ chosen: "Mac B", later: [], differs: [] });
  });

  it("reaches no computer before it is known to be the owner's", async () => {
    using app = setup();
    app.ownsC(null);
    app.set(A, LIVE);
    expect(app.stand().differs).toEqual(["Mac B"]);
    await app.choose(LIVE);
    await settled();
    expect(app.saved).toEqual(["mac-a Mac A", "mac-b Mac A"]);
    app.ownsC(false);
    await settled();
    expect(app.saved).toHaveLength(2);
    app.ownsC(true);
    await settled();
    expect(app.has(C)).toEqual(LIVE);
  });

  it("takes no work from a computer that was removed, nor from one that is paired under its id", async () => {
    using app = setup();
    const both = { ...LIVE, takesFrom: [OTHER, { environmentId: C, name: "Mac C" }] };
    await app.choose(both);
    app.paired(A, B, C);
    await settled();
    expect(app.has(A)).toEqual(both);
    // Removed and there again before anything was saved.
    app.paired(A, C);
    app.paired(A, B, C);
    await settled();
    expect(app.has(A)?.takesFrom.map(({ name }) => name)).toEqual(["Mac C"]);
    // The owner's own word counts again.
    await app.choose(both);
    await settled();
    expect(app.has(A)).toEqual(both);
  });

  it("leaves the list to the app of the computer for live work", async () => {
    using app = setup();
    const onB = { ...OTHER, takesFrom: [{ environmentId: C, name: "Mac C" }] };
    await app.choose(onB);
    app.paired(A, B, C);
    app.paired(A, B);
    await settled();
    expect(app.has(A)).toEqual(onB);
  });

  it("waits until that computer has told its settings", async () => {
    using app = setup([C]);
    app.set(C, undefined);
    await app.choose(LIVE);
    app.away([]);
    await settled();
    expect(app.saved).toHaveLength(2);
    app.set(C, null);
    await settled();
    expect(app.has(C)).toEqual(LIVE);
  });

  it("hands on a choice that changed while the one before was under way", async () => {
    using app = setup();
    const under = app.hold();
    await app.choose(LIVE);
    await app.choose(OTHER);
    await settled();
    // Under way to a connected computer is nothing to tell the owner.
    expect(app.stand()).toEqual({ chosen: "Mac B", later: [], differs: [] });
    for (const land of under.splice(0)) land();
    await settled();
    expect(app.has(B)).toEqual(OTHER);
    expect(app.has(C)).toEqual(OTHER);
    expect(app.owed()).toEqual([]);
  });

  it("takes the tickets of the owner's computers that are there when it is named", () => {
    const at = (environmentId: EnvironmentId, rest: Partial<Computer> = {}): Computer => ({
      environmentId,
      name: NAMES.get(environmentId)!,
      connected: true,
      isOwn: true,
      ...rest,
    });
    const D = EnvironmentId.make("mac-d");
    const live = liveComputerOf(at(A), [
      at(A),
      at(B),
      at(C, { connected: false }),
      at(D, { name: "Mac D", isOwn: false }),
    ]);
    expect(live).toEqual({ ...LIVE, takesFrom: [{ environmentId: B, name: "Mac B" }] });
    expect([A, B, C, D].map((id) => takesFrom(live, id))).toEqual([true, true, false, false]);
    const more = allowing(live, at(C), true);
    expect(more.takesFrom.map(({ name }) => name)).toEqual(["Mac B", "Mac C"]);
    expect(allowing(more, at(C), true)).toEqual(more);
    expect(allowing(more, at(B), false).takesFrom.map(({ name }) => name)).toEqual(["Mac C"]);
  });

  it("hands on a list that changed alone", async () => {
    using app = setup();
    await app.choose(LIVE);
    await settled();
    const longer = allowing(LIVE, OTHER, true);
    await app.choose(longer);
    await settled();
    expect([A, B, C].map(app.has)).toEqual([longer, longer, longer]);
    app.set(B, LIVE);
    expect(app.stand().differs).toEqual(["Mac B"]);
  });

  it("goes nowhere when it could not be saved here", async () => {
    using app = setup([], [A]);
    expect(await app.choose(LIVE)).toBe(false);
    expect(app.saved).toEqual(["mac-a Mac A"]);
    expect(app.owed()).toEqual([]);
  });

  it("names one that refused, tries it once, and again when asked to", async () => {
    using app = setup([], [B]);
    await app.choose(LIVE);
    await settled();
    expect(app.saved.filter((line) => line.startsWith("mac-b"))).toHaveLength(1);
    expect(app.stand()).toEqual({ chosen: "Mac A", later: [], differs: ["Mac B"] });
    app.live.share(app.registry, B);
    await settled();
    expect(app.saved.filter((line) => line.startsWith("mac-b"))).toHaveLength(2);
  });

  it("never writes to a computer nobody asked it to: a different choice there is only named", async () => {
    using app = setup();
    app.set(B, OTHER);
    await settled();
    expect(app.saved).toEqual([]);
    expect(app.stand()).toEqual({ chosen: null, later: [], differs: ["Mac B"] });
  });
});
