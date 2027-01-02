import type { Computer } from "@t3tools/client-runtime/harness/computers";
import type { StepsAnswer } from "@t3tools/client-runtime/harness/next-steps";
import { useEffect, useState } from "react";

const HOLD_MS = 2000;

/** What the computers' connections make of the list of waiting chats. */
export interface Connection {
  readonly answer: StepsAnswer;
  /** The names of the computers whose chats may wait unseen. */
  readonly away: ReadonlyArray<string>;
  readonly notConnected: ReadonlyArray<Computer>;
}

/** The computers whose chats a list may miss; of a list of one computer only that one. */
export const missingIn = (
  { away, notConnected }: Connection,
  environmentId: Computer["environmentId"] | null,
): ReadonlyArray<string> =>
  environmentId === null
    ? away
    : notConnected.flatMap((computer) =>
        computer.environmentId === environmentId && away.includes(computer.name)
          ? [computer.name]
          : [],
      );

const missesMore = (now: Connection, before: Connection) =>
  now.notConnected.some(
    ({ environmentId }) =>
      !before.notConnected.some((computer) => computer.environmentId === environmentId),
  );

/**
 * What the screen says about the connection: for two seconds after one is lost, still what it
 * said before, because a phone that wakes up reconnects in less. Only for words: a button goes by
 * the connection itself.
 */
export function useHeldConnection(now: Connection): Connection {
  const [last, setLast] = useState(now);
  const [held, setHeld] = useState<Connection | null>(null);
  if (now !== last) {
    setLast(now);
    if (missesMore(now, last) || (now.answer === "lost" && last.answer !== "lost")) {
      setHeld(held ?? last);
    } else if (
      held !== null &&
      now.answer !== "lost" &&
      now.answer !== "reading" &&
      !missesMore(now, held)
    ) {
      setHeld(null);
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the hold by the clock
  useEffect(() => {
    if (held === null) return;
    const timer = setTimeout(() => setHeld(null), HOLD_MS);
    return () => clearTimeout(timer);
  }, [held]);
  return held ?? now;
}
