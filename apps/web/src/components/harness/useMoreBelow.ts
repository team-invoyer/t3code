import { useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

/** Less than a line: nothing worth a hint is hidden. */
const SLACK_PX = 8;

/** Measures now and whenever the box or one of its parts changes its size. Returns its end. */
export function followParts(element: HTMLElement, measure: () => void): () => void {
  let stop = () => {};
  // Its parts grow by themselves, as a picture does once it is there.
  const follow = () => {
    stop();
    stop = observeResize(
      [element, ...element.querySelectorAll(":scope > *, :scope > * > *")],
      measure,
    );
    measure();
  };
  const parts = new MutationObserver(follow);
  parts.observe(element, { childList: true, subtree: true });
  follow();
  return () => {
    stop();
    parts.disconnect();
  };
}

/** Whether a box that scrolls goes on below what it shows. `watch` is its ref. */
export function useMoreBelow() {
  const [more, setMore] = useState(false);
  const box = useRef<HTMLElement | null>(null);
  const watch = (element: HTMLElement | null) => {
    box.current = element;
    if (element === null) return;
    const measure = () =>
      setMore(element.scrollHeight - element.scrollTop - element.clientHeight > SLACK_PX);
    element.addEventListener("scroll", measure, { passive: true });
    const stop = followParts(element, measure);
    return () => {
      stop();
      element.removeEventListener("scroll", measure);
    };
  };
  const goOn = () =>
    box.current?.scrollBy({ top: box.current.clientHeight / 2, behavior: "smooth" });
  return { more, watch, goOn };
}
