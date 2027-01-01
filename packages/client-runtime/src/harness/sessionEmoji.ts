import {
  isLiveBroken,
  lookOfChat,
  lookOfStep,
  type SessionLook as Look,
} from "@t3tools/shared/sessionLook";

import type { ThreadListStatus } from "../state/threadStatus.ts";
import type { StatusRow } from "./statusList.ts";
import type { SidebarSession } from "./ticketGroups.ts";

/** How the state of a session looks, on web and phone. For the eye only: the words beside it say it. */
export const SESSION_EMOJI: Readonly<Record<Look, string>> = {
  needsYou: "✋",
  working: "🔨",
  waits: "⏳",
  failed: "❌",
  stopped: "⛔",
  parked: "💤",
  lost: "🔌",
  done: "✅",
  merged: "🔀",
};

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
  const look = lookOfChat(chat);
  // What a lost computer last did is not what it does now; what it asked still waits.
  const isOld = look === null || look === "working" || look === "waits" || look === "done";
  return emojiOf(own === "lost" && isOld && !isLiveBroken(chat.step) ? own : (look ?? own));
}

/** Of a row that says what one session does. */
export function rowEmoji({ state, now }: Pick<StatusRow, "state" | "now">): string {
  const look = typeof now === "string" ? null : lookOfStep(now);
  const isToldByStep =
    state === "needsYou" || state === "working" || (typeof now !== "string" && isLiveBroken(now));
  return SESSION_EMOJI[(isToldByStep ? look : null) ?? state];
}
