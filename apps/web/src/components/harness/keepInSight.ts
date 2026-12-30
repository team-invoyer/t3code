import { followParts } from "./useMoreBelow";

/** As a ref on the marked row of a list that scrolls: called once, when the row gets the mark. */
export const keepInSight = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

/** The same for a row that other rows can push away: until the owner scrolls the menu themselves. */
export function stayInSight(row: HTMLElement | null) {
  const box = row?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  const content = box?.firstElementChild;
  if (row === null || box == null || !(content instanceof HTMLElement)) return keepInSight(row);
  let isLeft = false;
  const leave = () => {
    isLeft = true;
  };
  const events = ["wheel", "touchmove"] as const;
  for (const event of events) box.addEventListener(event, leave, { passive: true });
  const stop = followParts(content, () => {
    if (!isLeft) keepInSight(row);
  });
  return () => {
    stop();
    for (const event of events) box.removeEventListener(event, leave);
  };
}
