import { useRef, useState } from "react";

/** So many stand there at once, the others after a tap. Each is whole: a cut one could hide its end. */
export const COMMANDS_SHOWN = 3;
/** A double tap is no answer to what its first tap has just shown. */
const LOOK_MS = 800;
const UNKNOWN = Number.POSITIVE_INFINITY;

/**
 * "Put it live" lets these commands run, so it answers only once the last of them has been on
 * screen. Until then a press shows what is missing.
 */
export function useCommandsFirst(
  count: number,
  from: { readonly now: () => number; readonly toEnd: () => void },
): {
  /** All of them stand in the list, not only the first ones. */
  readonly open: boolean;
  readonly show: () => void;
  /** What is known of the list as it is drawn. */
  readonly drawn: (size: {
    readonly height?: number;
    readonly content?: number;
    readonly offset?: number;
  }) => void;
  readonly press: (answer: () => void) => void;
} {
  const [open, setOpen] = useState(count <= COMMANDS_SHOWN);
  const size = useRef({ height: 0, content: UNKNOWN, offset: 0 });
  const seen = useRef(count === 0);
  const shownAt = useRef(Number.NEGATIVE_INFINITY);

  const show = () => {
    if (open) return;
    // What was measured is the folded list.
    size.current.content = UNKNOWN;
    setOpen(true);
  };
  return {
    open,
    show,
    drawn: (part) => {
      Object.assign(size.current, part);
      const { content, height, offset } = size.current;
      if (open && offset + height >= content - 1) seen.current = true;
    },
    press: (answer) => {
      if (open && seen.current) {
        if (from.now() - shownAt.current >= LOOK_MS) answer();
        return;
      }
      shownAt.current = from.now();
      if (!open) return show();
      from.toEnd();
      seen.current = true;
    },
  };
}
