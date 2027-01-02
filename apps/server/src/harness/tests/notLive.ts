import type { HarnessTestNotLive } from "@t3tools/contracts/harnessTests";

import { noteText } from "../units/HarnessEngine.ts";

// The owner said OK, and it does not go live: the same click would change nothing. Its question ends
// with a note in place of the answer, so what the owner is shown is read from there again.

/** Why, and what follows: `next` in the owner's words, `chat` in the chat's. */
export interface NotLive extends Omit<HarnessTestNotLive, "since"> {
  readonly chat: string;
}
type Way = Pick<NotLive, "reason" | "next" | "chat">;

const NEXT = "The chat asks again.";

const CHECKS: Way = {
  reason: "checks",
  next: NEXT,
  chat: "Repair them, test it again and ask again.",
};
const COMMIT: Way = {
  reason: "commit",
  next: NEXT,
  chat: "Test that one and ask again.",
};
const FINDING: Way = {
  reason: "security",
  next: NEXT,
  chat: "Repair it, test it again and ask again.",
};
const REVIEW: Way = {
  reason: "security",
  next: NEXT,
  chat: "Have the tested commit reviewed and ask again.",
};
const BASE: Way = {
  reason: "base",
  next: NEXT,
  chat: "Take that in, test it again and ask again.",
};
const OTHER: Way = {
  reason: "other",
  next: NEXT,
  chat: "Put that right and ask again.",
};
const WAYS = [CHECKS, COMMIT, FINDING, REVIEW, BASE, OTHER];

const sentence = (text: string) => text.replace(/[^.!?]$/u, "$&.");

export const checksFailed: NotLive = { ...CHECKS, text: "Its checks failed." };
export const otherCommit = (number: number): NotLive => ({
  ...COMMIT,
  text: `Pull request ${number} has another commit than the tested one.`,
});
export const openFinding = (text: string): NotLive => ({ ...FINDING, text });
export const notReviewed = (text: string): NotLive => ({ ...REVIEW, text });
export const baseChanged = (branch: string): NotLive => ({
  ...BASE,
  text: `${branch} changed the same files since the test.`,
});
export const otherwise = (text: string): NotLive => ({ ...OTHER, text: sentence(text) });

const BEGINS = "Nothing was merged. ";
/** What the chat reads as the end of its question. */
export const notLiveNote = ({ text, chat }: NotLive) => noteText(`${BEGINS}${text} ${chat}`);
/** Null for every answer of the owner's own. */
export function notLiveIn(answer: string | undefined): NotLive | null {
  const begins = noteText(BEGINS);
  if (answer?.startsWith(begins) !== true) return null;
  const said = answer.slice(begins.length);
  const way = WAYS.find(({ chat }) => said.endsWith(` ${chat}`));
  return way === undefined ? null : { ...way, text: said.slice(0, -way.chat.length - 1) };
}

/** One text for the owner. */
export const whyNotLive = ({ text, next }: Pick<NotLive, "text" | "next">) => `${text} ${next}`;
