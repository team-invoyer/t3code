/** So long a button has stood in its place, on screen, before a press on it counts. */
const STEADY_MS = 700;
/** Less is no move: text is drawn anew, a label grows by a digit. */
const MOVED_PX = 4;
/** A list that follows its end pushes a button away with every new line, and brings it back. */
const HOP_MS = 300;

interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Place extends Point {
  readonly width: number;
  readonly height: number;
}

export interface Press {
  /** The time in the event itself, by the clock that `stands` is told. */
  readonly madeAt: number;
  /** It goes on from a press that was meant for something else, or from before: a held key. */
  readonly isRepeat: boolean;
  /** By a pointer. A key and a screen reader reach the button itself, wherever it stands. */
  readonly isAimed: boolean;
  /** Where the pointer was, as `Place` counts: then the button may be on a hop. */
  readonly point?: Point;
}

/** `drawn` was seen once, and maybe not painted yet. */
type Since = number | "drawn";
/** One place where it was seen, and is seen again and again. */
interface Spot {
  readonly place: Place;
  /** Since it came there last. */
  readonly since: Since;
  /** How long it stood there in all. */
  readonly stoodMs: number;
  /** Since when it is elsewhere; null for the one where it is. */
  readonly leftAt: number | null;
}
interface Stood {
  readonly answers: string;
  readonly inSight: Since;
  readonly lookedAt: number;
  /** Where it is now comes first. */
  readonly spots: readonly [Spot, ...ReadonlyArray<Spot>];
  /** The one where it has stood longest, and since when that is so. */
  readonly home: Place;
  readonly homeSince: Since;
}

const isAt = (a: Place, b: Place) =>
  Math.abs(a.x - b.x) <= MOVED_PX &&
  Math.abs(a.y - b.y) <= MOVED_PX &&
  Math.abs(a.x + a.width - b.x - b.width) <= MOVED_PX &&
  Math.abs(a.y + a.height - b.y - b.height) <= MOVED_PX;
const isOn = ({ height, width, x, y }: Place, point: Point) =>
  point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;

/**
 * For one button that answers, allows, puts live or writes to Invoyer. A press meant for what stood
 * there before does nothing, be it by mouse, finger, key or screen reader. `place` is null while
 * the button is out of sight. `answers` names the question: two can have the same words and place.
 */
export function steadyPress(): {
  /**
   * Tell it about ten times a second, each time in a frame of its own, until the button has stood
   * for as long as needed, and again when anything may have moved it. While it says that something
   * did, look again in the next frame: the button may be back at once.
   */
  readonly stands: (place: Place | null, answers: string, at: number) => boolean;
  /** Whether a press counts, with where the button stands now. */
  readonly counts: (press: Press, place: Place | null, answers: string) => boolean;
} {
  let stood: Stood | null = null;
  /** `isPainted`: false at a press, which is no frame of its own and says nothing of the painting. */
  const look = (place: Place | null, answers: string, at: number, isPainted: boolean): boolean => {
    const wasThere = stood !== null;
    const before = stood?.answers === answers ? stood : null;
    if (place === null) {
      stood = null;
      return wasThere;
    }
    if (before === null) {
      const spots = [{ place, since: "drawn", stoodMs: 0, leftAt: null }] as const;
      stood = {
        answers,
        inSight: "drawn",
        lookedAt: at,
        spots,
        home: place,
        homeSince: "drawn",
      };
      return true;
    }
    const goesOn = (since: Since): Since => (since === "drawn" && isPainted ? at : since);
    const [last, ...others] = before.spots;
    // Nobody looks at one that stands still, so a long time without a look says no more than this.
    const stoodMs = last.stoodMs + Math.min(at - before.lookedAt, HOP_MS);
    const left: ReadonlyArray<Spot> = [{ ...last, stoodMs }, ...others];
    const here = left.find((spot) => isAt(spot.place, place));
    const elsewhere = left.flatMap((spot) => {
      const leftAt = spot.leftAt ?? at;
      return spot === here || at - leftAt > HOP_MS ? [] : [{ ...spot, leftAt }];
    });
    const now: Spot = {
      ...(here ?? { place, stoodMs: 0 }),
      since: here === left[0] ? goesOn(last.since) : "drawn",
      leftAt: null,
    };
    const spots = [now, ...elsewhere] as const;
    const known = spots.find((spot) => spot.place === before.home);
    const home = spots.reduce(
      (most, spot) => (spot.stoodMs > most.stoodMs ? spot : most),
      known ?? spots[0],
    );
    stood = {
      answers,
      inSight: goesOn(before.inSight),
      lookedAt: at,
      spots,
      home: home.place,
      homeSince: home === known ? goesOn(before.homeSince) : home.since,
    };
    return here !== left[0];
  };
  return {
    stands: (place, answers, at) => look(place, answers, at, true),
    counts: ({ isAimed, isRepeat, madeAt, point }, place, answers) => {
      look(place, answers, madeAt, false);
      if (isRepeat || stood === null || place === null) return false;
      const isLong = (since: Since) => since !== "drawn" && madeAt - since >= STEADY_MS;
      if (!isAimed) return isLong(stood.inSight);
      const { home, homeSince, spots } = stood;
      // On a hop it can be where another button rests: only its own place counts.
      const isHere =
        spots[0].place === home || (point !== undefined && isOn(home, point) && isOn(place, point));
      return isHere && isLong(homeSince);
    },
  };
}
