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
  /** While set, a save is answered before that server's settings show it: once these are called. */
  let shows: Array<() => void> | null = null;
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
        const show = () => registry.set(choice(environmentId), value);
        if (works && shows !== null) shows.push(show);
        else if (works) show();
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
    showLater: (): Array<() => void> => (shows = []),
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

  const onList = (app: ReturnType<typeof setup>, id: EnvironmentId = A) =>
    app.has(id)?.takesFrom.map(({ name }) => name);
  const TAKES_ALL = { ...LIVE, takesFrom: [LIVE, OTHER, { environmentId: C, name: "Mac C" }] };

  it("takes no work from a computer that is not paired when the app starts", async () => {
    using app = setup([C]);
    for (const id of [A, B, C]) app.set(id, TAKES_ALL);
    await settled();
    // Not read yet, which is not the same as none.
    expect(app.saved).toEqual([]);
    app.paired(C);
    await settled();
    // One that is off stays, and so does its own.
    expect(onList(app)).toEqual(["Mac A", "Mac C"]);
    expect(app.owed()).toEqual([C]);
    app.away([]);
    await settled();
    expect([onList(app, B), onList(app, C)]).toEqual([onList(app), onList(app)]);
    app.paired(A, B, C);
    await settled();
    expect(onList(app)).toEqual(["Mac A", "Mac C"]);
  });

  it("takes no work from one that is paired before the list is known", async () => {
    using app = setup();
    app.set(A, undefined);
    app.paired(A, C);
    app.paired(A, B, C);
    app.set(A, TAKES_ALL);
    await settled();
    expect(onList(app)).toEqual(["Mac A", "Mac C"]);
    // The owner's own word counts, from another computer's app too.
    app.set(A, TAKES_ALL);
    await settled();
    expect(onList(app)).toEqual(["Mac A", "Mac B", "Mac C"]);
  });

  it("keeps one that was paired while another computer had the live work, until it is removed", async () => {
    using app = setup();
    app.set(A, OTHER);
    app.paired(A, B);
    app.paired(A, B, C);
    app.set(A, TAKES_ALL);
    await settled();
    expect(onList(app)).toEqual(["Mac A", "Mac B", "Mac C"]);
    app.paired(A, B);
    await settled();
    expect(onList(app)).toEqual(["Mac A", "Mac B"]);
  });

  it("tries once more to take one off when its own server is back", async () => {
    const refuses = [A];
    using app = setup([], refuses);
    app.set(A, TAKES_ALL);
    app.paired(A, C);
    app.away([A]);
    app.paired(A, B, C);
    await settled();
    expect(onList(app)).toEqual(["Mac A", "Mac B", "Mac C"]);
    refuses.pop();
    app.away([]);
    await settled();
    expect(onList(app)).toEqual(["Mac A", "Mac C"]);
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

  const TAKES_B = allowing(LIVE, OTHER, true);
  it.each([
    ["one more is allowed", LIVE, TAKES_B],
    ["one is taken off", TAKES_B, LIVE],
    ["the computer is chosen", null, LIVE],
    ["none is chosen", LIVE, null],
  ])("reaches the others when its own server shows late that %s", async (_, before, after) => {
    using app = setup();
    for (const id of [A, B, C]) app.set(id, before);
    const shows = app.showLater();
    await app.choose(after);
    await settled();
    // What was made counts at once, and nobody is through before it shows.
    expect(app.owed()).toEqual([B, C]);
    expect(app.saved.map((line) => line.slice(0, 5))).toEqual(["mac-a", "mac-b", "mac-c"]);
    expect(app.registry.get(app.live.standAtom)).toEqual({ chosen: after, later: [], differs: [] });
    while (shows.length > 0) {
      for (const show of shows.splice(0)) show();
      await settled();
    }
    expect([A, B, C].map(app.has)).toEqual([after, after, after]);
    expect([app.owed(), app.saved.length]).toEqual([[], 3]);
    // Another app's later word counts again, also the one from before.
    app.set(A, before);
    expect(app.registry.get(app.live.standAtom).chosen).toEqual(before);
  });

  it("is owed before its own server answers, as a reload would lose the answer", async () => {
    using app = setup();
    for (const id of [A, B, C]) app.set(id, LIVE);
    const chosen = app.choose(TAKES_B);
    expect(app.owed()).toEqual([B, C]);
    // Not saved yet, so nobody gets it, and nobody is through because it has the old one.
    expect(app.saved).toEqual(["mac-a Mac A"]);
    app.away([C]);
    app.away([]);
    expect(app.owed()).toEqual([B, C]);
    await chosen;
    await settled();
    expect([A, B, C].map(app.has)).toEqual([TAKES_B, TAKES_B, TAKES_B]);
  });

  it("goes by the last press while an earlier one still shows", async () => {
    using app = setup([C]);
    app.set(A, LIVE);
    app.set(B, LIVE);
    const shows = app.showLater();
    await app.choose(TAKES_B);
    // The list the owner sees has the first press already, so the second builds on it.
    const both = allowing(
      app.registry.get(app.live.standAtom).chosen!,
      { environmentId: C, name: "Mac C" },
      true,
    );
    await app.choose(both);
    await settled();
    const [first, ...others] = shows.splice(0);
    first!();
    await settled();
    expect(app.registry.get(app.live.standAtom).chosen).toEqual(both);
    for (const show of others) show();
    await settled();
    for (const show of shows.splice(0)) show();
    await settled();
    expect(app.has(B)).toEqual(both);
    expect(app.owed()).toEqual([C]);
  });

  it("takes a computer off again although the other one shows the press before it late", async () => {
    using app = setup();
    for (const id of [A, B, C]) app.set(id, LIVE);
    const shows = app.showLater();
    await app.choose(TAKES_B);
    shows.splice(0, 1)[0]!();
    await settled();
    // Mac B and C were given it, and still show what they had before: the very list that is chosen now.
    await app.choose(LIVE);
    const [toB, toC, home, ...rest] = shows.splice(0);
    home!();
    await settled();
    for (const show of [toB!, toC!, ...rest, ...shows.splice(0)]) show();
    await settled();
    expect([A, B, C].map(app.has)).toEqual([LIVE, LIVE, LIVE]);
    expect(app.saved.filter((line) => line.startsWith("mac-b"))).toHaveLength(2);
    expect(app.owed()).toEqual([]);
  });

  it("gives it once more to one that went away before it answered", async () => {
    using app = setup();
    for (const id of [A, B, C]) app.set(id, LIVE);
    const under = app.hold();
    await app.choose(TAKES_B);
    await settled();
    app.away([B]);
    // Whether it arrived nobody knows, and what the app shows of Mac B is from before.
    await app.choose(LIVE);
    app.away([]);
    await settled();
    expect(app.saved.filter((line) => line.startsWith("mac-b"))).toHaveLength(2);
    for (const land of under.splice(0)) land();
    await settled();
    expect([app.has(B), app.owed()]).toEqual([LIVE, []]);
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

  it("takes nobody's tickets by itself when it is named, and keeps its own list", () => {
    const named = (environmentId: EnvironmentId) => ({
      environmentId,
      name: NAMES.get(environmentId)!,
    });
    expect(liveComputerOf(named(A), null)).toEqual(LIVE);
    const onB = { ...OTHER, takesFrom: [named(C)] };
    expect(liveComputerOf(named(A), onB)).toEqual(LIVE);
    expect(liveComputerOf({ ...named(B), name: "Mac B2" }, onB)).toEqual({
      ...onB,
      name: "Mac B2",
    });

    const live = allowing(LIVE, named(B), true);
    expect([A, B, C].map((id) => takesFrom(live, id))).toEqual([true, true, false]);
    const more = allowing(live, named(C), true);
    expect(more.takesFrom.map(({ name }) => name)).toEqual(["Mac B", "Mac C"]);
    expect(allowing(more, named(C), true)).toEqual(more);
    expect(allowing(more, named(B), false).takesFrom.map(({ name }) => name)).toEqual(["Mac C"]);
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
    using app = setup([C], [A]);
    app.set(B, OTHER);
    // Mac C is owed something from before, and stays so.
    app.live.share(app.registry, C);
    expect(await app.choose(LIVE)).toBe(false);
    await settled();
    expect(app.saved).toEqual(["mac-a Mac A"]);
    expect(app.owed()).toEqual([C]);
    expect(app.has(B)).toEqual(OTHER);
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
