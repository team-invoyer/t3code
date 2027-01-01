import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";

import type { ThreadListStatus } from "../state/threadStatus.ts";
import type { StatusRow } from "./statusList.ts";
import { isForOwner, isLiveBroken } from "./stepCopy.ts";
import type { SidebarSession } from "./ticketGroups.ts";

/** How the state of a session looks, on web and phone. For the eye only: the words beside it say it. */
export const SESSION_EMOJI = {
  needsYou: "✋",
  working: "🔨",
  waits: "⏳",
  failed: "❌",
  stopped: "⛔",
  parked: "💤",
  lost: "🔌",
  done: "✅",
  merged: "🔀",
} as const;
type Look = keyof typeof SESSION_EMOJI;

/** Null where the step says nothing of the state. */
function lookOfStep(step: HarnessNextStep): Look | null {
  if (step.liveStopped !== undefined) return "stopped";
  if (isLiveBroken(step)) return "failed";
  switch (step.kind) {
    case "unblock":
      return "stopped";
    case "stage":
      return step.failed ? "failed" : "needsYou";
    case "working":
      return step.background === undefined ? "working" : "waits";
    case "held":
    case "units":
      return "waits";
    case "done":
      return "done";
    case "none":
      if (step.waitsFor !== undefined || step.waitsForChecks !== undefined) return "waits";
      return step.parked === true || step.commandsWait === true ? "parked" : null;
    default:
      return isForOwner(step) ? "needsYou" : null;
  }
}

const STATUS_LOOK: Record<ThreadListStatus, Look | null> = {
  connecting: "waits",
  reconnecting: "waits",
  offline: "lost",
  approval: "needsYou",
  input: "needsYou",
  action: "needsYou",
  request: "needsYou",
  preparing: "working",
  working: "working",
  waiting: "waits",
  failed: "failed",
  limited: "failed",
  ready: null,
};

const emojiOf = (look: Look | null): string | null => (look === null ? null : SESSION_EMOJI[look]);

/** Of a session in a list of chats; null for one at rest with nothing to tell. */
export function sessionEmoji({
  state,
  chat,
}: Pick<SidebarSession, "state" | "chat">): string | null {
  const own = STATUS_LOOK[state];
  if (chat === null) return emojiOf(own);
  const look = lookOfStep(chat.step);
  if (isLiveBroken(chat.step)) return emojiOf(look);
  const isAside = chat.asideUntil !== null && (look === null || isForOwner(chat.step));
  if (isAside) return SESSION_EMOJI.parked;
  // A sub-session asks in its ticket's chat, so its own step does not say it.
  if (chat.asks !== undefined) return SESSION_EMOJI.needsYou;
  // What a lost computer last did is not what it does now.
  return emojiOf(own === "lost" && !isForOwner(chat.step) ? own : (look ?? own));
}

/** Of a row that says what one session does. */
export function rowEmoji({ state, now }: Pick<StatusRow, "state" | "now">): string {
  const look = typeof now === "string" ? null : lookOfStep(now);
  const isToldByStep =
    state === "needsYou" || state === "working" || (typeof now !== "string" && isLiveBroken(now));
  return SESSION_EMOJI[(isToldByStep ? look : null) ?? state];
}
