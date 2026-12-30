interface OpenRow {
  readonly close: () => void;
}

/**
 * The swipeable rows of one list. One is open at a time, and a swipe never presses what it began
 * on: the gesture library leaves the press alone in rows that were drawn while their page was
 * hidden, as Waiting is under a chat opened from an alert.
 */
export function makeRowSwipes() {
  let open: OpenRow | null = null;
  let swiped = false;
  return {
    /** Every touch on a row, before anything else. */
    touch: () => {
      swiped = false;
    },
    willOpen: (row: OpenRow) => {
      swiped = true;
      if (open !== row) open?.close();
      open = row;
    },
    closed: (row: OpenRow) => {
      if (open === row) open = null;
    },
    press: (work: () => void) => {
      const ignored = swiped;
      swiped = false;
      if (!ignored) work();
    },
  };
}

export type RowSwipes = ReturnType<typeof makeRowSwipes>;
