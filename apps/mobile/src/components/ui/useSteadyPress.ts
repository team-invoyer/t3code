import { type Place, steadyPress } from "@t3tools/client-runtime/harness/steady-press";
import { type RefObject, useEffect, useRef, useState } from "react";

import { isInSight, type ScreenSight, watchSight } from "./screenSight";

const SETTLING_MS = 100;
const SETTLED_MS = 250;

/**
 * Nothing tells that a button was moved, by scrolling or by what loads above it, so all in sight are
 * looked at together: often until each has stood still, then seldom. Looked at only when touched, a
 * button would refuse the first tap after every scroll.
 */
const inSight = new Set<() => boolean>();
let timer: ReturnType<typeof setTimeout> | undefined;

function lookIn(ms: number) {
  clearTimeout(timer);
  timer = inSight.size === 0 ? undefined : setTimeout(lookAtAll, ms);
}

function lookAtAll() {
  let isSettled = true;
  for (const look of inSight) isSettled = look() && isSettled;
  lookIn(isSettled ? SETTLED_MS : SETTLING_MS);
}

/**
 * For a button that answers a question, allows something, puts it live or writes to Invoyer: only a
 * press that began on it after it stood still counts. The second tap of a double tap that opened
 * its page does not. `answers` is what it is about; with another one its time starts anew.
 */
export function useSteadyPress<Button extends { readonly getBoundingClientRect: () => Place }>(
  answers: string,
  onPress: () => void,
  screen: ScreenSight,
): {
  readonly ref: RefObject<Button | null>;
  /** The finger is on it. */
  readonly begin: (event: { readonly nativeEvent: { readonly timestamp: number } }) => void;
  /** The finger left it: a press without a touch, as by a screen reader, goes by itself. */
  readonly forget: () => void;
  readonly press: () => void;
} {
  const { navigation, app } = screen;
  const ref = useRef<Button>(null);
  const [{ counts, look }] = useState(() => {
    const guard = steadyPress();
    const placeNow = () => {
      const place = ref.current?.getBoundingClientRect();
      return place === undefined || place.width === 0 ? null : place;
    };
    /** Whether a press on it counts that was made at that time. */
    const counts = (about: string, madeAt: number, isAimed = true, place = placeNow()) =>
      guard.counts({ madeAt, isRepeat: false, isAimed }, place, about);
    return {
      counts,
      /** Tells whether it has stood still for long enough. */
      look: (about: string, isShown = true) => {
        const place = isShown ? placeNow() : null;
        const now = performance.now();
        guard.stands(place, about, now);
        return counts(about, now, true, place);
      },
    };
  });
  const began = useRef<{ readonly answers: string; readonly counts: boolean }>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- where a native view stands is known outside React
  useEffect(() => {
    const lookNow = () => look(answers);
    const cover = () => {
      look(answers, false);
      if (inSight.delete(lookNow) && inSight.size === 0) lookIn(0);
    };
    const show = () => {
      cover();
      lookNow();
      inSight.add(lookNow);
      lookIn(SETTLING_MS);
    };
    if (isInSight({ navigation, app })) show();
    const stop = watchSight({ navigation, app }, (isIn) => (isIn ? show() : cover()));
    return () => {
      cover();
      stop();
    };
  }, [answers, app, look, navigation]);

  return {
    ref,
    begin: ({ nativeEvent }) => {
      began.current = { answers, counts: counts(answers, nativeEvent.timestamp) };
    },
    forget: () => {
      began.current = null;
    },
    press: () => {
      const start = began.current;
      began.current = null;
      // A screen reader presses without a touch.
      const isMeant =
        start === null
          ? counts(answers, performance.now(), false)
          : start.counts && start.answers === answers;
      if (isMeant) onPress();
    },
  };
}
