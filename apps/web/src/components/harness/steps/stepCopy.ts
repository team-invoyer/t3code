import type { HarnessNextStep, HarnessSignoff } from "@t3tools/contracts/harnessSessions";
import { part, plural, type useGT } from "gt-react";

type GT = ReturnType<typeof useGT>;

export interface StepCopy {
  readonly title: string;
  /** The step in a few words, for the sidebar. */
  readonly short: string;
  readonly detail: string | null;
}

function signoffCopy(signoff: HarnessSignoff, gt: GT): string {
  switch (signoff) {
    case "push-confirm":
      return gt`Push waits for your click`;
    case "prod-smoke-pass":
      return gt`Production testing passed · confirm it`;
    case "smoke-pass":
      return gt`Testing passed · confirm to unlock push`;
  }
}

function requestCopy(
  step: Extract<HarnessNextStep, { readonly kind: "request" }>,
  gt: GT,
): StepCopy {
  const signoff = step.signoff === null ? null : signoffCopy(step.signoff, gt);
  switch (step.request) {
    case "questions": {
      const count = step.questions;
      return {
        title: gt`${plural({ count }, { one: part`Answer ${{ count }} question`, other: part`Answer ${{ count }} questions` })}`,
        short: gt({ context: "verb, answer a chat's question" })`Answer`,
        detail: signoff ?? gt`The chat can’t go on without you.`,
      };
    }
    case "command":
      return {
        title: gt`Allow a command`,
        short: gt`Allow a command`,
        detail: signoff ?? gt`The chat can’t go on without you.`,
      };
    case "secret":
      return {
        title: gt`Enter a secret`,
        short: gt`Enter a secret`,
        detail: gt`The chat can’t go on without you.`,
      };
    case "settings":
      return {
        title: gt`Approve the folder's hooks and permissions`,
        short: gt`Approve the folder`,
        detail: gt`The chat can’t start before that.`,
      };
    case "action":
      return {
        title: gt`Action needed`,
        short: gt`Action needed`,
        detail: gt`The chat waits for something only you can do.`,
      };
    case "guest":
      return {
        title: gt`A guest message waits`,
        short: gt`A guest message waits`,
        detail: gt`Send it on or dismiss it in the chat.`,
      };
  }
}

function stageTitle(stage: number, gt: GT): string {
  if (stage <= 4) return gt`Continue the brainstorm`;
  if (stage <= 6) return gt`Continue coding`;
  if (stage === 7) return gt`Start the test`;
  if (stage === 8) return gt`Continue the test`;
  return stage <= 10 ? gt`Continue shipping` : gt`Test the live version`;
}

/** The first thing a question says: "Connect Chrome" of "Connect Chrome, then start the test". */
export const shortAsk = (ask: string) =>
  /^.{3,}?(?=(?:\s+now)?(?:[,;.?!](?:\s|$)|\n|$))/iu.exec(ask)?.[0] ?? ask;

/** How a chat's next step reads, in every place that shows it. */
export function stepCopy(step: HarnessNextStep, gt: GT): StepCopy {
  switch (step.kind) {
    case "request":
      return requestCopy(step, gt);
    case "stuck":
      return {
        title: gt`This chat is stuck waiting`,
        short: gt`Stuck waiting`,
        detail: step.reason,
      };
    case "held":
      return {
        title:
          step.reason === "limit"
            ? gt`Waiting for an account with room`
            : gt`Waiting for the connection to Claude`,
        short: gt({ context: "a chat waits by itself" })`Waiting`,
        // The failed turn and its notice in the chat already say that it goes on by itself.
        detail: null,
      };
    case "working":
      return {
        title:
          step.plan === null
            ? gt`Working`
            : gt`Working on step ${{ step: step.plan.step }} of ${{ of: step.plan.of }}`,
        short: gt`Working`,
        detail: step.plan?.name ?? null,
      };
    case "units": {
      const count = step.titles.length;
      return {
        title: gt`${plural({ count }, { one: part`Waiting for ${{ count }} coding session`, other: part`Waiting for ${{ count }} coding sessions` })}`,
        short: gt({ context: "a chat waits by itself" })`Waiting`,
        detail: step.titles.join(" · "),
      };
    }
    case "ask":
      return { title: step.ask, short: shortAsk(step.ask), detail: step.recap };
    case "merge": {
      const { files, lines } = step;
      const size =
        files === null || lines === null
          ? null
          : gt`${plural({ files }, { one: part`${{ files }} file`, other: part`${{ files }} files` })}, ${plural({ lines }, { one: part`${{ lines }} line`, other: part`${{ lines }} lines` })}.`;
      return {
        title: gt`Merge pull request ${{ number: step.pullRequest }}`,
        short: gt({ context: "verb, merge a pull request" })`Merge`,
        detail: [
          // Before stage 9 the owner has not confirmed the test.
          step.stage >= 9 ? gt`Tested and confirmed.` : null,
          size,
          gt`Merging also approves it.`,
        ]
          .filter(Boolean)
          .join(" "),
      };
    }
    case "mergeBlocked": {
      const title = gt`Pull request ${{ number: step.pullRequest }} can’t be merged yet`;
      if (step.on !== null) {
        return {
          title,
          short: gt`Merge PR #${{ number: step.on }} first`,
          detail: gt`It builds on pull request ${{ number: step.on }}, which must be merged first.`,
        };
      }
      return {
        title,
        short: gt`Fix the pull request`,
        detail:
          step.reason === "conflicts"
            ? gt`It has conflicts with the branch it goes into.`
            : step.reason === "checks"
              ? gt`Its checks failed.`
              : gt`Its base is a branch that is already merged.`,
      };
    }
    case "unblock":
      return {
        title: gt`Unblock this ticket`,
        short: gt({ context: "verb, unblock a ticket" })`Unblock`,
        detail: step.reason,
      };
    case "stage": {
      const title = stageTitle(step.stage, gt);
      const stage = [step.stage, step.stageLabel].filter(Boolean).join(" ");
      return {
        title,
        short: title,
        detail:
          step.note ??
          (step.failed
            ? gt`Its last turn failed. Taken from the ticket, which is at ${{ stage }}.`
            : gt`Taken from the ticket, which is at ${{ stage }}.`),
      };
    }
    case "done":
      return {
        title: gt`Verified live`,
        short: gt`Verified live`,
        detail: gt`Nothing is left to do here.`,
      };
    case "unread":
      if (!step.failed) {
        const title = gt`Reading the ticket…`;
        return { title, short: title, detail: null };
      }
      return {
        title: gt`${{ ticket: step.ticket }} could not be read`,
        short: gt`Ticket not read`,
        detail: gt`Its next step shows once Invoyer answers.`,
      };
    case "none": {
      const title =
        step.reportsTo === null
          ? (step.recap ?? gt`Nothing to do here`)
          : gt`Reports to ${{ coordinator: step.reportsTo }}`;
      return { title, short: title, detail: step.reportsTo === null ? null : step.recap };
    }
  }
}
