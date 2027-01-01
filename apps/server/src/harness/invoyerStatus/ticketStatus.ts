import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { ownerText } from "@t3tools/shared/ownerText";
import { isLiveBroken, lookOfChat, type SessionLook } from "@t3tools/shared/sessionLook";

import { maskSecrets } from "../gate/maskSecrets.ts";

// What Invoyer's Today page shows of a ticket's chat. Invoyer writes the state before the words.

const STATES = {
  needsYou: "needs_owner",
  working: "working",
  waits: "waiting",
  failed: "failed",
  stopped: "blocked",
  parked: "parked",
  done: "done",
} as const satisfies Partial<Record<SessionLook, string>>;
type State = (typeof STATES)[keyof typeof STATES];

export interface TicketStatus {
  readonly code: string;
  readonly state: State;
  readonly now: string | null;
  readonly next: string | null;
  readonly since: string;
}

const MAX_TEXT = 200;
/** Far more than is sent, and little enough to look through. */
const MAX_READ = 4_000;
const HIDDEN = "…";
const ADDRESS = /\b[a-z][a-z\d+.-]*:\/\/\S+/giu;
/** `/a/b`, `~/a`, `../a`, `a/b/c` and `a/b.ts`, but not "and/or" or a date. */
const PATH =
  /(?<![\p{L}\p{N}_/])(?=[^\s]*\p{L})(?:(?:~|\.{1,2})?\/[\w.@~+-]+(?:\/[\w.@~+-]*)*|[\w.@+-]+(?:\/[\w.@+-]+){2,}\/?|[\w.@+-]+\/[\w@+-]*\.\w{1,8})/gu;
/** Words an agent marked as code: a command, when there are several. */
const CODE = /`+([^`]+)`+/gu;

/** One line of plain text without a secret, a command or a path; null when nothing is left. */
export function plainLine(text: string | null | undefined): string | null {
  if (text == null) return null;
  const said = maskSecrets(ownerText(text.slice(0, MAX_READ)), "prose")
    .replace(CODE, (_, code: string) => (/\s/u.test(code.trim()) ? HIDDEN : code))
    .replace(ADDRESS, HIDDEN)
    .replace(PATH, HIDDEN)
    // A zero-width joiner stays: it makes one emoji of several.
    .replace(/(?:(?!\u200D)[\p{Cc}\p{Cf}\s])+/gu, " ")
    .replace(/\*\*|__/gu, "")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(said)) return null;
  const letters = Array.from(said);
  return letters.length <= MAX_TEXT
    ? said
    : `${letters
        .slice(0, MAX_TEXT - 1)
        .join("")
        .replace(/[\s\u200D]+$/u, "")}…`;
}

type StepOf<K extends HarnessNextStep["kind"]> = Extract<HarnessNextStep, { readonly kind: K }>;

function requestWords(step: StepOf<"request">, question: string | null): string {
  if (step.signoff === "test-ok") return "Your check of the test";
  if (step.signoff === "go-live") return "Put it live";
  if (step.signoff !== null) return "Your sign-off";
  switch (step.request) {
    case "questions":
      return (
        question ??
        (step.questions > 1 ? `Answer ${step.questions} questions` : "Answer a question")
      );
    // Never which one.
    case "command":
      return "Allow a command";
    case "secret":
      return "Enter a secret";
    case "settings":
      return "Approve the folder's settings";
    case "action":
      return "Something only you can do";
    case "guest":
      return "A guest message";
  }
}

function stageWords({ failed, look, note, stage, test }: StepOf<"stage">): string {
  if (failed) return note ?? "Its last turn failed";
  if (test === "notRight") return "Go on with what is not right";
  if (look !== undefined) {
    return ["Look at the live version", look.what].filter(Boolean).join(" · ");
  }
  if (stage <= 4) return "Continue the brainstorm";
  if (stage <= 6) return "Continue coding";
  if (stage <= 8) return stage === 7 ? "Start the test" : "Continue the test";
  return stage <= 10 ? "Continue shipping" : "Test the live version";
}

/** What a chat does or asks, without its state. */
function words(step: HarnessNextStep, question: string | null): string | null {
  if (step.liveStopped !== undefined) return "Its live step stopped at a command";
  if (isLiveBroken(step)) return step.liveBroken?.why ?? "The live check failed";
  switch (step.kind) {
    case "request":
      return requestWords(step, question);
    case "stuck":
      return "It is stuck and can't go on by itself";
    case "held":
      return step.reason === "limit" ? "An account with room" : "The connection to Claude";
    // What a command it left running is called can be the command itself.
    case "working":
      return step.plan?.name ?? null;
    case "units":
      return step.titles.join(" · ");
    case "ask":
      return step.ask;
    case "merge":
      return `Merge pull request ${step.pullRequest}`;
    case "mergeBlocked":
      return `Pull request ${step.pullRequest} can't be merged yet`;
    case "unblock":
      return step.reason;
    case "stage":
      return stageWords(step);
    case "none":
      if (step.waitsFor !== undefined) return step.waitsFor.computer;
      if (step.waitsForChecks !== undefined) return "The checks of its pull request";
      if (step.commandsWait === true) return "It is merged, its commands wait";
      return step.parked === true ? "It works, and is not live yet" : null;
    case "done":
    case "unread":
      return null;
  }
}

/** Null for a chat at rest that has nothing to tell. */
export function ticketStatus(input: {
  readonly code: string;
  readonly chat: HarnessChatStep;
  /** The first line of what it asks the owner now. */
  readonly question: string | null;
  /** When its live version was found right. */
  readonly verifiedAt: string | null;
}): TicketStatus | null {
  const { chat, code, question, verifiedAt } = input;
  const look = lookOfChat(chat);
  if (look === null || look === "lost" || look === "merged") return null;
  const { step } = chat;
  const plan = step.kind === "working" || step.kind === "units" ? step.plan : null;
  return {
    code,
    state: STATES[look],
    now: plainLine(words(step, question)),
    next: plainLine(plan?.next),
    since:
      (look === "done" ? verifiedAt : null) ??
      (look === "stopped" ? step.liveStopped?.at : null) ??
      chat.since,
  };
}
