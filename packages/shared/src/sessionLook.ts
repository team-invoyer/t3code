import {
  type HarnessChatStep,
  type HarnessNextStep,
  isOwnersStep,
} from "@t3tools/contracts/harnessSessions";

/** The states of a session, for everything that shows or reports one. */
export type SessionLook =
  | "needsYou"
  | "working"
  | "waits"
  | "failed"
  | "stopped"
  | "parked"
  | "lost"
  | "done"
  | "merged";

/** Whether a step is the owner's. A live step that stopped is, whatever its chat does meanwhile. */
export const isForOwner = (step: HarnessNextStep): boolean =>
  step.liveStopped !== undefined || isOwnersStep(step);

/**
 * How far in front a step stands: a live step that stopped halfway, then a live version that is
 * broken, then all others.
 */
export const liveRank = (step: HarnessNextStep): 0 | 1 | 2 =>
  step.liveStopped !== undefined
    ? 0
    : step.liveBroken !== undefined ||
        // An older server says it only of this kind.
        (step.kind === "stage" && step.test === "liveBad")
      ? 1
      : 2;

/** Something is wrong on the live system: red wherever it stands, and nothing to put off. */
export const isLiveBroken = (step: HarnessNextStep): boolean => liveRank(step) < 2;

/**
 * Whether a chat's task list is shown. What an agent left open in a chat that is done is nobody's
 * to do; it is not checked off either.
 */
export const showsTasks = (
  step: HarnessNextStep,
  { done, of }: { readonly done: number; readonly of: number },
): boolean => done === of || step.kind !== "done" || isLiveBroken(step);

/** Null where the step says nothing of the state. */
export function lookOfStep(step: HarnessNextStep): SessionLook | null {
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

/** The same of a chat: the owner may have put it aside, or it asks in its ticket's chat. */
export function lookOfChat(chat: HarnessChatStep): SessionLook | null {
  const look = lookOfStep(chat.step);
  if (isLiveBroken(chat.step)) return look;
  if (chat.asideUntil !== null && (look === null || isForOwner(chat.step))) return "parked";
  return chat.asks === undefined ? look : "needsYou";
}
