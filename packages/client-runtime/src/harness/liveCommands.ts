import { HARNESS_TEST_ANSWERS } from "@t3tools/contracts/harnessTests";

const { notLiveYet, notRight, notYet } = HARNESS_TEST_ANSWERS;
const NO: ReadonlySet<string> = new Set([notLiveYet, notRight, notYet]);

/**
 * Whether an answer to a question with commands for the live system can let them run. Its chat reads
 * a typed one as it likes, so each is a yes that is not one of the plain no's.
 */
export const letsCommandsRun = (answer: string): boolean =>
  answer.trim() !== "" && !NO.has(answer.trim());

/** So long a line stands there before it counts: none that flew past does, and no double click. */
const LOOK_MS = 500;
const SEEN = Number.NEGATIVE_INFINITY;

/**
 * Which lines of the commands have really been on screen, each as it is wrapped. The list is
 * watched, not what was asked of it: scrolling to a place is not seeing it.
 */
export function seenLines(now: () => number): {
  /** Tell it with every change, from the first drawing on: for each line whether it is in sight. */
  readonly look: (inSight: ReadonlyArray<boolean>) => void;
  /** The first line that has not been seen; null when all have. */
  readonly missing: () => number | null;
} {
  /** Since when each line is in sight; null while it is not. */
  let since: ReadonlyArray<number | null> | null = null;
  const isSeen = (from: number | null, at: number) => from !== null && at - from >= LOOK_MS;
  return {
    look: (inSight) => {
      const at = now();
      const before = since;
      const isSame = before?.length === inSight.length;
      since = inSight.map((isIn, line) => {
        const from = isSame ? before[line]! : null;
        if (isSeen(from, at)) return SEEN;
        // What stood there when the owner came to it needs no wait.
        return isIn ? (from ?? (before === null ? SEEN : at)) : null;
      });
    },
    missing: () => {
      // A list that is hidden has no lines, and nobody has seen it.
      if (since === null || since.length === 0) return 0;
      const at = now();
      const line = since.findIndex((from) => !isSeen(from, at));
      return line === -1 ? null : line;
    },
  };
}
