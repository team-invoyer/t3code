import { ASK_TO_GO_LIVE, ASK_WITH_THE_COMMAND } from "@t3tools/contracts/harnessCcd";
import {
  type HarnessChatStep,
  type HarnessNextStep,
  type HarnessSignoff,
  isOwnersStep,
  waitsOnOwner,
} from "@t3tools/contracts/harnessSessions";
import { type M, msg, part, plural } from "gt-i18n";

import type { StepsAnswer } from "./nextSteps.ts";
import { ownerText } from "@t3tools/shared/ownerText";

export interface StepCopy {
  readonly title: string;
  /** The step in a few words, for the sidebar. */
  readonly short: string;
  readonly detail: string | null;
}

/** The two questions about a test say what the owner does, not that there is a question. */
function testCopy(
  signoff: "test-ok" | "go-live",
  minutes: number | undefined,
  resolve: M,
): StepCopy {
  if (signoff === "test-ok") {
    const short = resolve(msg`Your check`);
    return {
      title:
        minutes === undefined
          ? short
          : resolve(
              msg`${plural({ count: minutes }, { one: part`Your check, about ${{ count: minutes }} minute`, other: part`Your check, about ${{ count: minutes }} minutes` })}`,
            ),
      short,
      detail: null,
    };
  }
  const title = resolve(msg`Put it live`);
  return { title, short: title, detail: null };
}

function signoffCopy(signoff: Exclude<HarnessSignoff, "test-ok" | "go-live">, resolve: M): string {
  switch (signoff) {
    case "push-confirm":
      return resolve(msg`Push waits for your click`);
    case "prod-smoke-pass":
      return resolve(msg`Production testing passed · confirm it`);
    case "smoke-pass":
      return resolve(msg`Testing passed · confirm to unlock push`);
  }
}

function requestCopy(
  step: Extract<HarnessNextStep, { readonly kind: "request" }>,
  resolve: M,
): StepCopy {
  const { signoff: token } = step;
  if (token === "test-ok" || token === "go-live") return testCopy(token, step.minutes, resolve);
  const signoff = token === null ? null : signoffCopy(token, resolve);
  const { from } = step;
  const waits =
    from === undefined
      ? null
      : step.others === undefined
        ? resolve(msg`Asked by ${{ title: from.title }}`)
        : resolve(msg`Asked by ${{ title: from.title }} and ${{ count: step.others }} more`);
  switch (step.request) {
    case "questions": {
      const count = step.questions;
      return {
        title: resolve(
          msg`${plural({ count }, { one: part`Answer ${{ count }} question`, other: part`Answer ${{ count }} questions` })}`,
        ),
        short: resolve(msg({ context: "verb, answer a chat's question" })`Answer`),
        detail: signoff,
      };
    }
    case "command": {
      const count = step.questions;
      const title =
        from !== undefined && count > 1
          ? resolve(msg`Allow ${{ count }} commands`)
          : resolve(msg`Allow a command`);
      return { title, short: title, detail: signoff ?? waits };
    }
    case "secret":
      return {
        title: resolve(msg`Enter a secret`),
        short: resolve(msg`Enter a secret`),
        detail: waits,
      };
    case "settings":
      return {
        title: resolve(msg`Approve the folder's hooks and permissions`),
        short: resolve(msg`Approve the folder`),
        detail: waits,
      };
    case "action":
      return {
        title: resolve(msg`Action needed`),
        short: resolve(msg`Action needed`),
        detail: waits,
      };
    case "guest":
      return {
        title: resolve(msg`A guest message waits`),
        short: resolve(msg`A guest message waits`),
        detail: waits,
      };
  }
}

function stageTitle(stage: number, resolve: M): string {
  if (stage <= 4) return resolve(msg`Continue the brainstorm`);
  if (stage <= 6) return resolve(msg`Continue coding`);
  if (stage === 7) return resolve(msg`Start the test`);
  if (stage === 8) return resolve(msg`Continue the test`);
  return stage <= 10 ? resolve(msg`Continue shipping`) : resolve(msg`Test the live version`);
}

/** Where the owner acts on a step when the ticket's chat has no card for what its sub-session asks. */
export function subSessionToOpen(
  step: HarnessNextStep,
  resolve: M,
): { readonly threadId: string; readonly label: string } | null {
  if ((step.kind !== "request" && step.kind !== "stuck") || step.from === undefined) return null;
  if (step.kind === "request" && (step.request === "command" || step.request === "settings")) {
    return null;
  }
  return { threadId: step.from.threadId, label: resolve(msg`Open the sub-session`) };
}

// The server knows a press by these words.
export { ASK_TO_GO_LIVE, ASK_WITH_THE_COMMAND };

/** What the owner writes about a test that asks nothing any more, as its chat reads it. */
export const notRightMessage = (remark: string) => `Not right: ${remark.trim()}`;

/** Written by the coordinator into the ticket when only the owner's answers are missing. */
const PARKED = /\bparked questions?\b/iu;

/** Whether a step is the owner's. A live step that stopped is, whatever its chat does meanwhile. */
export const isForOwner = (step: HarnessNextStep): boolean =>
  step.liveStopped !== undefined || isOwnersStep(step);
/** Whether a chat stands on the owner's list; one put aside does not, but for such a stop. */
export const waitsForOwner = (chat: HarnessChatStep): boolean =>
  chat.step.liveStopped !== undefined || waitsOnOwner(chat);

/** Its live step stopped, and the chat asks about that already: its card has the answers. */
export const asksAboutStop = (step: HarnessNextStep): boolean =>
  step.liveStopped !== undefined && step.kind === "request" && step.signoff === "go-live";

/**
 * What one click has the chat do about a step that asks nothing itself. `asks` goes to the agent and
 * stays English. It is a request, never an answer: what goes live is asked by the chat's question.
 */
export function stepRequest(
  step: HarnessNextStep,
  resolve: M,
): { readonly label: string; readonly asks: string } | null {
  if (step.liveStopped !== undefined) {
    if (asksAboutStop(step)) return null;
    return {
      label: resolve(
        msg({ context: "verb, the chat asks about a command once more" })`Ask me again`,
      ),
      asks: ASK_WITH_THE_COMMAND,
    };
  }
  if (step.kind === "none" && (step.parked === true || step.commandsWait === true)) {
    return { label: resolve(msg`Put it live`), asks: ASK_TO_GO_LIVE };
  }
  if (step.kind === "unblock" && PARKED.test(step.reason ?? "")) {
    return {
      label: resolve(msg({ context: "verb, the chat asks the owner its questions" })`Ask me`),
      asks: "Ask me your parked questions now.",
    };
  }
  if (step.kind !== "mergeBlocked") return null;
  const label = resolve(msg({ context: "verb, the chat repairs a pull request" })`Fix it`);
  if (step.reason === "checks") {
    return {
      label,
      asks: `The checks of pull request ${step.pullRequest} failed. Find out why, repair it and go on.`,
    };
  }
  return step.reason === "conflicts"
    ? {
        label,
        asks: `Pull request ${step.pullRequest} has conflicts with the branch it goes into. Take that one in, test again and go on.`,
      }
    : null;
}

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

/** A chat at rest that has nothing to say either: its bar would only read that there is nothing. */
export const saysNothing = (step: HarnessNextStep): boolean =>
  step.kind === "none" &&
  step.recap === null &&
  step.reportsTo === null &&
  step.waitsFor === undefined &&
  step.waitsForChecks === undefined &&
  step.commandsWait !== true &&
  step.parked !== true &&
  !isLiveBroken(step);

/** The first thing a question says: "Connect Chrome" of "Connect Chrome, then start the test". */
export const shortAsk = (ask: string) =>
  /^.{3,}?(?=(?:\s+now)?(?:[,;.?!](?:\s|$)|\n|$))/iu.exec(ask)?.[0] ?? ask;

/** How a chat's next step reads, in every place that shows it. */
export function stepCopy(step: HarnessNextStep, resolve: M): StepCopy {
  const { title, short, detail } = brokenFirst(step, writtenStepCopy(step, resolve), resolve);
  return {
    title: ownerText(title),
    short: ownerText(short),
    detail: detail === null ? null : ownerText(detail),
  };
}

/** The owner reads first what is wrong on the live system, then what its chat asks or does. */
function brokenFirst(step: HarnessNextStep, copy: StepCopy, resolve: M): StepCopy {
  const { liveBroken } = step;
  if (step.liveStopped !== undefined) {
    // At rest its stage says to go on, which only the owner's answer about the command allows.
    const atRest = step.kind === "stage" || step.kind === "none" || step.kind === "done";
    return {
      title: resolve(msg`Stopped: a command you didn't allow`),
      short: resolve(msg`Stopped on the way live`),
      detail: [
        resolve(msg`On ${{ computer: step.liveStopped.computer }}`),
        ...(atRest ? [] : [copy.title, copy.detail]),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  }
  if (liveBroken === undefined || (step.kind === "stage" && step.test === "liveBad")) return copy;
  const title = resolve(msg`The live check failed`);
  const atRest = step.kind === "none" || step.kind === "done";
  const detail = [liveBroken.why, ...(atRest ? [] : [copy.title, copy.detail])]
    .filter(Boolean)
    .join(" · ");
  return { title, short: title, detail: detail || null };
}

type AtWork = Extract<HarnessNextStep, { readonly kind: "working" | "units" }>;

/** What works now and, where the plan knows it, what comes after: "Write the rules · Next: Test". */
function workDetail(step: AtWork, resolve: M): string | null {
  if (step.kind === "working" && step.why !== undefined) return step.why;
  const now = step.kind === "units" ? step.titles : [step.plan?.name ?? step.background];
  const next = step.plan?.next;
  return (
    [...now, next === undefined ? null : resolve(msg`Next: ${{ step: next }}`)]
      .filter(Boolean)
      .join(" · ") || null
  );
}

/** A step as a list of tickets has room for it: one that works says at what, and what comes next. */
export function rowStep(step: HarnessNextStep, resolve: M): string {
  const { title, short, detail } = stepCopy(step, resolve);
  const isAtWork = (step.kind === "working" || step.kind === "units") && !isLiveBroken(step);
  if (!isAtWork) return title;
  return detail === null ? title : `${short} · ${detail}`;
}

function writtenStepCopy(step: HarnessNextStep, resolve: M): StepCopy {
  switch (step.kind) {
    case "request":
      return requestCopy(step, resolve);
    case "stuck":
      return {
        title:
          step.from === undefined
            ? resolve(msg`This chat is stuck waiting`)
            : resolve(msg`A sub-session is stuck waiting`),
        short: resolve(msg`Stuck waiting`),
        detail: step.from === undefined ? step.reason : `${step.from.title}: ${step.reason}`,
      };
    case "held":
      return {
        title:
          step.reason === "limit"
            ? resolve(msg`Waiting for an account with room`)
            : resolve(msg`Waiting for the connection to Claude`),
        short: resolve(msg({ context: "a chat waits by itself" })`Waiting`),
        // The failed turn and its notice in the chat already say that it goes on by itself.
        detail: null,
      };
    case "working":
      return {
        title:
          step.plan === null
            ? resolve(msg`Working`)
            : resolve(msg`Working on step ${{ step: step.plan.step }} of ${{ of: step.plan.of }}`),
        short: resolve(msg`Working`),
        detail: workDetail(step, resolve),
      };
    case "units": {
      const count = step.titles.length;
      return {
        title: resolve(
          msg`${plural({ count }, { one: part`Waiting for ${{ count }} coding session`, other: part`Waiting for ${{ count }} coding sessions` })}`,
        ),
        short: resolve(msg({ context: "a chat waits by itself" })`Waiting`),
        detail: workDetail(step, resolve),
      };
    }
    case "ask":
      return { title: step.ask, short: shortAsk(ownerText(step.ask)), detail: step.recap };
    case "merge": {
      const { files, lines } = step;
      const size =
        files === null || lines === null
          ? null
          : resolve(
              msg`${plural({ files }, { one: part`${{ files }} file`, other: part`${{ files }} files` })}, ${plural({ lines }, { one: part`${{ lines }} line`, other: part`${{ lines }} lines` })}.`,
            );
      return {
        title: resolve(msg`Merge pull request ${{ number: step.pullRequest }}`),
        short: resolve(msg({ context: "verb, merge a pull request" })`Merge`),
        detail: [size, resolve(msg`Merging also approves it.`)].filter(Boolean).join(" "),
      };
    }
    case "mergeBlocked": {
      const title = resolve(msg`Pull request ${{ number: step.pullRequest }} can’t be merged yet`);
      if (step.on !== null) {
        const first = resolve(msg`Merge PR #${{ number: step.on }} first`);
        return { title, short: first, detail: first };
      }
      return {
        title,
        short: resolve(msg`Fix the pull request`),
        detail:
          step.reason === "conflicts"
            ? resolve(msg`It has conflicts with the branch it goes into.`)
            : step.reason === "checks"
              ? resolve(msg`Its checks failed.`)
              : resolve(msg`Its base is a branch that is already merged.`),
      };
    }
    case "unblock":
      return {
        title: resolve(msg`Unblock this ticket`),
        short: resolve(msg({ context: "verb, unblock a ticket" })`Unblock`),
        detail: step.reason,
      };
    case "stage": {
      const title =
        step.test === "liveBad"
          ? resolve(msg`The live check failed`)
          : step.test === "notRight"
            ? resolve(msg`Go on with what is not right`)
            : step.merged === true
              ? resolve(msg`Continue shipping`)
              : stageTitle(step.stage, resolve);
      const failed = step.failed && !isLiveBroken(step);
      return {
        title,
        short: title,
        detail: step.why ?? step.note ?? (failed ? resolve(msg`Its last turn failed.`) : null),
      };
    }
    case "done":
      return {
        title: resolve(msg`Verified live`),
        short: resolve(msg`Verified live`),
        detail: null,
      };
    case "unread":
      if (!step.failed) {
        const title = resolve(msg`Reading the ticket…`);
        return { title, short: title, detail: null };
      }
      return {
        title: resolve(msg`${{ ticket: step.ticket }} could not be read`),
        short: resolve(msg`Ticket not read`),
        detail: null,
      };
    case "none": {
      if (step.waitsFor !== undefined) {
        const { commands, computer, on, running } = step.waitsFor;
        const waits = resolve(msg`Waits for ${{ computer }}`);
        if (commands === true && !running) {
          const title = resolve(msg`Merged, the commands wait`);
          return { title, short: title, detail: waits };
        }
        const title = running ? resolve(msg`Live step on ${{ computer }}`) : waits;
        const detail = running
          ? on === false
            ? resolve(msg`Not connected`)
            : null
          : on === true
            ? null
            : resolve(msg`Goes on once it is on.`);
        return { title, short: title, detail };
      }
      if (step.waitsForChecks !== undefined) {
        const title = resolve(msg`Waits for checks`);
        return { title, short: title, detail: null };
      }
      if (step.commandsWait === true) {
        const title = resolve(msg`Merged, the commands wait`);
        return { title, short: title, detail: null };
      }
      if (step.parked === true) {
        const title = resolve(msg`Not live yet`);
        return { title, short: title, detail: null };
      }
      const title =
        step.reportsTo === null
          ? (step.recap ?? resolve(msg`Nothing to do here`))
          : resolve(msg`Reports to ${{ coordinator: step.reportsTo }}`);
      return { title, short: title, detail: step.reportsTo === null ? null : step.recap };
    }
  }
}

/** "Connection lost", with the computer where there are several. */
export const connectionLost = (computer: string | null, resolve: M): string =>
  computer === null
    ? resolve(msg`Connection lost`)
    : resolve(msg`Connection to ${{ computer }} lost`);

/**
 * "3 chats wait on you", or what the empty list is worth. `lost`: the computer whose connection is
 * lost, where there are several.
 */
export function waitingHeading(
  count: number,
  answer: StepsAnswer,
  resolve: M,
  lost: string | null = null,
): string {
  if (count > 0) {
    return resolve(
      msg`${plural({ count }, { one: part`${{ count }} chat waits on you`, other: part`${{ count }} chats wait on you` })}`,
    );
  }
  switch (answer) {
    case "told":
      return resolve(msg`Nothing waits on you`);
    case "reading":
      return resolve(msg`Reading the chats…`);
    case "partial":
      return resolve(msg`Not every ticket could be read`);
    case "silent":
      return resolve(msg`No answer about your chats`);
    case "lost":
      return connectionLost(lost, resolve);
  }
}

/** Nothing for an empty list: its heading says it all. */
function openQuestions(answer: StepsAnswer, count: number, resolve: M): string | null {
  if (count === 0) return null;
  switch (answer) {
    case "told":
      return null;
    case "reading":
      return resolve(msg`Reading the chats…`);
    case "partial":
      return resolve(msg`Invoyer did not give some chats' tickets, so more may wait.`);
    case "silent":
      return resolve(msg`Resolver did not say it for every chat, so more may wait.`);
    case "lost":
      return resolve(msg`The connection is lost; this is what waited before.`);
  }
}

/** What the heading's count leaves open. `away` names the computers that are not connected. */
export function answerNote(
  answer: StepsAnswer,
  count: number,
  away: ReadonlyArray<string>,
  resolve: M,
): string | null {
  const open = openQuestions(answer, count, resolve);
  if (away.length === 0) return open;
  const computers = away.join(", ");
  const missing = resolve(
    msg`${plural({ count: away.length }, { "=1": part`${{ computers }} is not connected, so more may wait there.`, other: part`${{ computers }} are not connected, so more may wait there.` })}`,
  );
  return open === null ? missing : `${open} ${missing}`;
}
