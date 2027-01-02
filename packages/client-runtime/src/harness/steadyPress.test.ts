import { describe, expect, it } from "vite-plus/test";

import { type Place, type Press, steadyPress } from "./steadyPress.ts";

const PLACE: Place = { x: 900, y: 300, width: 120, height: 32 };
interface Seen {
  readonly place?: Partial<Place> | null;
  readonly answers?: string;
}

/** Looked at in every tenth of a second, as both apps do. */
function watched() {
  let now = 5_000;
  const guard = steadyPress();
  const at = ({ answers = "question 1", place = {} }: Seen) =>
    [place === null ? null : { ...PLACE, ...place }, answers] as const;
  const look = (seen: Seen) => guard.stands(...at(seen), now);
  return {
    look,
    /** The time passes, and nobody looks. */
    unseen: (ms: number) => void (now += ms),
    stands: (ms: number, seen: Seen | ((look: number) => Seen) = {}) => {
      let count = 0;
      for (const end = now + ms; now < end;) {
        now = Math.min(now + 100, end);
        look(typeof seen === "function" ? seen((count += 1)) : seen);
      }
    },
    /** `agoMs`: it is handled so long after it was made. */
    press: ({
      agoMs = 0,
      isRepeat = false,
      isAimed = true,
      point,
      ...seen
    }: Seen & { agoMs?: number } & Partial<Omit<Press, "madeAt">> = {}) =>
      guard.counts(
        { madeAt: now - agoMs, isRepeat, isAimed, ...(point === undefined ? {} : { point }) },
        ...at(seen),
      ),
  };
}

describe("a press that answers", () => {
  it("counts only on a button that has stood in its place for 700 ms since it was painted", () => {
    const { press, stands } = watched();
    // The second click of a double click that opened the page.
    stands(230);
    expect(press()).toBe(false);
    // Drawn at 100 ms, painted before the next look at 200 ms.
    stands(660);
    expect(press()).toBe(false);
    stands(10);
    expect(press()).toBe(true);
  });

  it("goes by when it was made, not by when the app came to it", () => {
    const { press, stands } = watched();
    stands(900);
    expect(press({ agoMs: 150 })).toBe(false);
    stands(100);
    expect(press({ agoMs: 50 })).toBe(true);
  });

  it("needs no more looks once the button has stood long enough", () => {
    const { press, stands, unseen } = watched();
    stands(900);
    unseen(60_000);
    expect(press()).toBe(true);
    // It is measured once more at the press itself.
    unseen(60_000);
    expect(press({ place: { y: 332 } })).toBe(false);
    expect(press({ place: { y: 332 } })).toBe(false);
    stands(900, { place: { y: 332 } });
    expect(press({ place: { y: 332 } })).toBe(true);
    expect(press({ place: null })).toBe(false);
  });

  it("starts anew when something above the button moves it", () => {
    const { press, stands } = watched();
    stands(1_000);
    stands(100, { place: { y: 332 } });
    expect(press({ place: { y: 332 } })).toBe(false);
    stands(700, { place: { y: 332 } });
    expect(press({ place: { y: 332 } })).toBe(false);
    stands(100, { place: { y: 332 } });
    expect(press({ place: { y: 332 } })).toBe(true);
    // It creeps: no step is large, and it still is somewhere else.
    for (const y of [334, 336, 338]) stands(100, { place: { y } });
    expect(press({ place: { y: 338 } })).toBe(false);
  });

  it("counts on a button that hops away with every line others write, and comes back", () => {
    const { press, stands } = watched();
    // As far as it is high, and first seen on a hop.
    const hopping = (count: number) => ({ place: { y: count % 4 === 1 ? 333 : 300 } });
    stands(600, hopping);
    expect(press()).toBe(false);
    stands(1_800, hopping);
    expect(press()).toBe(true);
    // On its way back: what is pressed is on it here, and where it stood.
    const onItsWay = { place: { y: 312 } };
    expect(press({ ...onItsWay, point: { x: 950, y: 320 } })).toBe(true);
    expect(press({ ...onItsWay, point: { x: 950, y: 340 } })).toBe(false);
    expect(press(onItsWay)).toBe(false);
    expect(press({ ...onItsWay, point: { x: 950, y: 320 }, answers: "question 2" })).toBe(false);
  });

  it("does not take what hopped into its place for the button that stood there", () => {
    const { press, stands } = watched();
    const point = { x: 950, y: 310 };
    // The next row's button, which is there only while the list has not followed yet.
    stands(5_000, (count) => ({ place: { y: count % 4 === 0 ? 300 : 333 } }));
    expect(press({ place: { y: 300 }, point })).toBe(false);
    // Moved for good, it takes as long as any other.
    stands(700, { place: { y: 300 } });
    expect(press({ place: { y: 300 }, point })).toBe(false);
    stands(200, { place: { y: 300 } });
    expect(press({ place: { y: 300 }, point })).toBe(true);
  });

  it("does not ask of a key or of a screen reader that the button stands still", () => {
    const { press, stands } = watched();
    const moving = (count: number) => ({ place: { y: 300 + 10 * (count % 3) } });
    stands(600, moving);
    expect(press({ isAimed: false })).toBe(false);
    stands(300, moving);
    expect(press({ isAimed: false })).toBe(true);
    expect(press()).toBe(false);
    expect(press({ isAimed: false, answers: "question 2" })).toBe(false);
  });

  it("does not mind a pixel, nor a label that grows a little", () => {
    const { press, stands } = watched();
    stands(500);
    stands(400, { place: { y: 301, width: 122 } });
    expect(press({ place: { y: 301, width: 122 } })).toBe(true);
  });

  it("starts anew with another question under the same words in the same place", () => {
    const { press, stands } = watched();
    stands(5_000);
    expect(press({ answers: "question 2" })).toBe(false);
    stands(600, { answers: "question 2" });
    expect(press({ answers: "question 2" })).toBe(false);
    stands(300, { answers: "question 2" });
    expect(press({ answers: "question 2" })).toBe(true);
  });

  it("is none by a key that is held down, however long the button stands", () => {
    const { press, stands } = watched();
    stands(5_000);
    expect(press({ isRepeat: true })).toBe(false);
    expect(press()).toBe(true);
  });

  it("tells when a button came, moved or went, so that it is looked at for as long as needed", () => {
    const { look } = watched();
    expect(look({})).toBe(true);
    expect(look({})).toBe(false);
    expect(look({ place: { y: 332 } })).toBe(true);
    expect(look({ place: { y: 332 }, answers: "question 2" })).toBe(true);
    expect(look({ place: null })).toBe(true);
    expect(look({ place: null })).toBe(false);
  });
});
