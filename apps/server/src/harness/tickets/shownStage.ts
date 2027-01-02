import type { HarnessTestState } from "@t3tools/contracts/harnessTests";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ownPullRequest } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { type LiveStep, LiveSteps, onlyMerged } from "../tests/LiveSteps.ts";
import { commandsHere } from "../tests/ownCommands.ts";
import { answeredTestQuestions } from "../tests/testQuestions.ts";
import { type StoredTest, TestStore } from "../tests/TestStore.ts";
import { ticketCodeOf } from "./sessionRule.ts";
import { isShipped } from "./TicketService.ts";

// Invoyer keeps one stage for a ticket, and its chat moves it. Once a ticket was live, that stage
// says so until the chat gets to the next one, while a new pull request is tested beside it.

/** A ticket's newest test, as far as its stage goes. */
export interface TestedChange {
  readonly state: HarnessTestState | null;
  /** Of its pull request. */
  readonly number: number | null;
  /** Its commands on the live system have not all run. */
  readonly onlyMerged: boolean;
}
/** The stage that a newer change than the live one is at; null when there is none. */
type Change = 8 | 9 | 10 | null;

const LABELS = { 8: "In testing", 9: "Accepted", 10: "Ready for shipping" } as const;

export const testedChange = (
  test: Pick<StoredTest, "ticket" | "run" | "state" | "record">,
  steps: ReadonlyArray<LiveStep>,
  /** Its own chat has commands left. */
  isLeft: boolean,
): TestedChange => {
  const step = steps.find(({ ticket, run }) => ticket === test.ticket && run === test.run);
  return {
    state: test.state,
    number: test.record?.pullRequest?.number ?? null,
    onlyMerged: isLeft || onlyMerged(step, test.record?.live ?? null),
  };
};

/** Whether a chat of the ticket has this pull request, merged. */
export const isMergedIn = (
  code: string,
  chats: ReadonlyArray<OrchestrationV2ThreadShell>,
  number: number | null,
): boolean =>
  chats.some(
    (chat) =>
      ticketCodeOf(chat) === code &&
      (chat.pullRequests ?? []).some(
        (link) => link.number === number && link.snapshot?.state === "merged",
      ),
  );

export function newestChange(
  code: string,
  chats: ReadonlyArray<OrchestrationV2ThreadShell>,
  test: TestedChange | null,
): Change {
  if (test?.onlyMerged === true) return 10;
  const links = chats.flatMap((chat) =>
    ticketCodeOf(chat) === code ? [chat.pullRequests ?? []] : [],
  );
  const isOpen = links.some((own) => ownPullRequest(own)?.snapshot?.state === "open");
  const isMerged = test !== null && isMergedIn(code, chats, test.number);
  switch (isMerged ? null : (test?.state ?? null)) {
    case "testing":
    case "fixing":
    case "ready":
    case "notRight":
      return 8;
    case "accepted":
      return isOpen ? 9 : null;
    default:
      return isOpen ? 8 : null;
  }
}

/** What the owner reads as a ticket's stage. What may be done with it goes by Invoyer's own. */
export const shownStage = <
  S extends { readonly stage: number; readonly stageLabel: string | null },
>(
  standing: S,
  change: Change,
): S =>
  // Only that one does a newer change make untrue.
  change === null || !isShipped(standing.stage)
    ? standing
    : { ...standing, stage: change, stageLabel: LABELS[change] };

/** The same for whole lists. What can't be read here costs nobody the list. */
export const withShownStage = Effect.fn("HarnessTickets.withShownStage")(function* <
  S extends { readonly code: string; readonly stage: number; readonly stageLabel: string | null },
>(tickets: ReadonlyArray<S>) {
  const newest = yield* (yield* TestStore).newest;
  const steps = yield* (yield* LiveSteps).all;
  const chats = yield* (yield* ThreadManagementService)
    .getShellSnapshot({ location: "active" })
    .pipe(
      Effect.map(({ threads }) => threads),
      Effect.catch((error) =>
        Effect.logWarning("The chats' pull requests could not be read", { error }).pipe(
          Effect.as([]),
        ),
      ),
    );
  const testOf = (code: string) => newest.find(({ ticket }) => ticket === code);
  // Only there does what waits change the stage.
  const answered = tickets.some(
    ({ code, stage }) => isShipped(stage) && testOf(code)?.record?.pullRequest != null,
  )
    ? yield* answeredTestQuestions.pipe(
        Effect.catch((error) =>
          Effect.logWarning("The answers about the tests could not be read", { error }).pipe(
            Effect.as([]),
          ),
        ),
      )
    : [];
  return yield* Effect.forEach(
    tickets,
    Effect.fnUntraced(function* (ticket) {
      const { code } = ticket;
      const test = testOf(code);
      if (test === undefined) return shownStage(ticket, newestChange(code, chats, null));
      const isMerged = isMergedIn(code, chats, test.record?.pullRequest?.number ?? null);
      const isLeft = (yield* commandsHere(test, answered, steps, isMerged)) !== null;
      return shownStage(ticket, newestChange(code, chats, testedChange(test, steps, isLeft)));
    }),
  );
});
