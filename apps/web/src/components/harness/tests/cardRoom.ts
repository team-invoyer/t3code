import * as Atom from "effect/reactivity/Atom";

/**
 * By `threadKey` of a chat: the card of a test there can't show every line the owner checks. What
 * stands above it gives way then, until the card is gone; else it would open and fold in turns.
 */
export const cardIsCrampedAtom = Atom.family((chat: string) =>
  Atom.make(false).pipe(Atom.withLabel(`harness-tests:card-is-cramped:${chat}`)),
);

/** Whether the last line to check lies under the answers, which stay in sight. */
export function hidesLines(card: Element): boolean {
  const body = card.querySelector("[data-harness-test-body]");
  const line = body?.querySelector("ol > li:last-child");
  const answers = body?.querySelector("[data-harness-test-answers]")?.parentElement;
  if (body == null || line == null || answers == null) return false;
  const bottom = line.getBoundingClientRect().bottom + body.scrollTop;
  return bottom > answers.getBoundingClientRect().top + 1;
}
