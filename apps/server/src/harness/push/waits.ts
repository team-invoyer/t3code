import {
  type HarnessChatStep,
  type HarnessNextStep,
  isOwnersStep,
} from "@t3tools/contracts/harnessSessions";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { TICKET_STAGE_READY_FOR_TESTING } from "@t3tools/contracts/tickets";
import * as DateTime from "effect/DateTime";

import { PARKED_TOPIC } from "../units/UnitBoard.ts";
import { CUT_STUCK_TOPIC, noticeAnswered, type OwnerNotice } from "../waiting/OwnerNotices.ts";

// When a chat's wait reaches the owner's phone, and in which words. The words are fixed: they pass
// through Apple and show on the lock screen, where a title or a question could name a client.

export interface Wait {
  readonly since: string;
  readonly body: string;
  /**
   * It can't go on without an answer: a request other than folder settings, a stuck wait or a live
   * step that stopped.
   */
  readonly asks: boolean;
  /** It is about a ticket's test, which a tap opens instead of the chat. */
  readonly test: boolean;
}
export type Told = Pick<Wait, "since" | "asks">;

type StepOf<K extends HarnessNextStep["kind"]> = Extract<HarnessNextStep, { readonly kind: K }>;

const requestText = ({ request, questions, signoff }: StepOf<"request">): string => {
  if (signoff === "test-ok") return "Is ready for your check";
  if (signoff === "go-live") return "Waits for your OK to go live";
  if (signoff !== null) return "Waits for your sign-off";
  switch (request) {
    case "questions":
      return questions > 1 ? `Has ${questions} questions for you` : "Has a question for you";
    case "command":
      return "Asks to run a command";
    case "secret":
      return "Needs a secret from you";
    case "settings":
      return "Its folder's settings need your OK";
    case "action":
      return "Needs something only you can do";
    case "guest":
      return "A guest message waits";
  }
};

/** Null for the steps that are not the owner's. A live step that stopped is, whatever its chat does. */
const stepText = (step: HarnessNextStep): string | null => {
  if (step.liveStopped !== undefined) return "Stopped on the way live";
  switch (step.kind) {
    case "request":
      return requestText(step);
    case "stuck":
      return "Is stuck and can't go on by itself";
    case "ask":
      return "Waits for your answer";
    case "merge":
      return `Pull request ${step.pullRequest} is ready to merge`;
    case "mergeBlocked":
      return `Pull request ${step.pullRequest} can't be merged yet`;
    case "unblock":
      return "Is blocked";
    case "stage":
      if (step.failed) return "Its last turn failed";
      if (step.test === "liveBad") return "Its live check failed";
      if (step.look !== undefined) return "Waits for your look at the live version";
      return step.stage === TICKET_STAGE_READY_FOR_TESTING
        ? "Ready for testing"
        : "Stopped and waits for you";
    case "held":
    case "working":
    case "units":
    case "done":
    case "unread":
    case "none":
      return null;
  }
};

/** What an open chat waits on the owner for: its own step first, else what its agent told them. */
export const waitOf = (
  chat: HarnessChatStep | undefined,
  notice: OwnerNotice | undefined,
): Wait | null => {
  if (chat === undefined || chat.asideUntil !== null) return null;
  const { step } = chat;
  const { liveStopped } = step;
  // A chat that goes on says since when it does, not since when that step stands still.
  const since = isOwnersStep(step) ? chat.since : (liveStopped?.at ?? chat.since);
  const body = stepText(step);
  if (body !== null) {
    const asks =
      liveStopped !== undefined ||
      step.kind === "stuck" ||
      (step.kind === "request" && step.request !== "settings");
    const signoff = step.kind === "request" ? step.signoff : null;
    return { since, body, asks, test: signoff === "test-ok" || signoff === "go-live" };
  }
  return notice === undefined
    ? null
    : { since: notice.since, body: "Needs you", asks: false, test: false };
};

const ms = (at: DateTime.Utc | null | undefined) => (at == null ? 0 : DateTime.toEpochMillis(at));

type Seen = Pick<
  OrchestrationV2ThreadShell,
  "lastVisitedAt" | "latestUserAuthoredMessageAt" | "opens"
>;

/** Whether the owner opened the chat or wrote in it at or after `since`, on any device. */
export const ownerWasIn = (shell: Seen, since: string): boolean =>
  // A visit is dated by the chat's last change, which can be older than a notice; an open is not.
  Math.max(
    ms(shell.lastVisitedAt),
    ms(shell.latestUserAuthoredMessageAt),
    shell.opens?.openedAt ?? 0,
  ) >= Date.parse(since);

/**
 * Whether a wait is worth an alert after what the owner was `told` about the chat: when it only
 * had stopped before and can't go on without them now, or a newer one, once they were in it.
 */
export const isNews = (wait: Wait, told: Told | undefined, shell: Seen): boolean =>
  told === undefined ||
  // A guest message or a needed action is dated by the chat's last turn, as its stop before was.
  (wait.asks && !told.asks) ||
  (Date.parse(wait.since) > Date.parse(told.since) && ownerWasIn(shell, told.since));

/** What an agent told the owner, Resolver's word that a chat stopped for good, parked questions. */
const ASKING_TOPICS = ["thread ", "push:", PARKED_TOPIC, CUT_STUCK_TOPIC];

/** Whether a notice asks for the owner in a chat. Everything else is only listed on the Mac. */
export const noticeAsks = (notice: OwnerNotice): boolean =>
  notice.threadId !== null && ASKING_TOPICS.some((topic) => notice.id.startsWith(topic));

/** The newest of a chat's notices that is not answered yet; parked questions end with their answers. */
export const openNotice = (
  notices: ReadonlyArray<OwnerNotice>,
  /** The chats the notices are about: a sub-session's is answered there. */
  chats: ReadonlyMap<string, Parameters<typeof noticeAnswered>[1]>,
): OwnerNotice | undefined =>
  notices
    .filter((notice) => {
      const chat = chats.get(notice.threadId ?? "");
      return (
        chat !== undefined && (notice.id.startsWith(PARKED_TOPIC) || !noticeAnswered(notice, chat))
      );
    })
    .reduce<OwnerNotice | undefined>(
      (newest, notice) => (newest === undefined || notice.since > newest.since ? notice : newest),
      undefined,
    );
