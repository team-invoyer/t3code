import { useRef, useState } from "react";

/** A little of what stands above a line shows that nothing was left out. */
const ABOVE = 20;

/** Of a box that scrolls: whether text is out of sight below. */
export function useMoreBelow(scrollTo: (y: number) => void): {
  /** Goes on by what is in sight; null at the end of the text. */
  readonly more: (() => void) | null;
  /** What is known of the box as it is drawn. */
  readonly place: (part: {
    readonly height?: number;
    readonly content?: number;
    readonly offset?: number;
  }) => void;
} {
  const box = useRef({ height: 0, content: 0, offset: 0 });
  const [hasMore, setHasMore] = useState(false);
  return {
    more: hasMore ? () => scrollTo(box.current.offset + box.current.height - ABOVE) : null,
    place: (part) => {
      box.current = { ...box.current, ...part };
      const { content, height, offset } = box.current;
      setHasMore(height > 0 && content > offset + height + 1);
    },
  };
}
