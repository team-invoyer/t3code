import { MessageId } from "@t3tools/contracts/baseSchemas";
import { CCD_WRAP_UP_MESSAGE_ID_PREFIX } from "@t3tools/contracts/harnessCcd";
import type { OrchestrationV2Actor } from "@t3tools/contracts/orchestrationV2";

import { resolveSnoozePreset } from "../state/threadSettled.ts";

/** A wrap-up click's message id: the prefix tells the server it was a click, not typed text. */
export function wrapUpReplyMessageId(unique: string): MessageId {
  return MessageId.make(`${CCD_WRAP_UP_MESSAGE_ID_PREFIX}${unique}`);
}

/**
 * Whether the words of a message are not the owner's: an agent or Resolver sent it, or the owner
 * clicked a button of an agent's.
 */
export const isAgentsMessage = (message: {
  readonly id: string;
  readonly createdBy?: OrchestrationV2Actor;
}): boolean =>
  message.createdBy === "agent" ||
  message.createdBy === "system" ||
  message.id.startsWith(CCD_WRAP_UP_MESSAGE_ID_PREFIX);

/** 9:00 the next time it is morning: today's for a night owl, else tomorrow's. */
export function nextMorning(now: Date): string {
  const day = now.getHours() < 5 ? "today" : "tomorrow";
  return resolveSnoozePreset({ kind: "at", day, time: "09:00" }, now)!.snoozedUntil;
}
