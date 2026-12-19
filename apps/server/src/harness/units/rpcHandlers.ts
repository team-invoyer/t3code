import {
  HARNESS_UNIT_WS_METHODS,
  HarnessUnitError,
  HarnessUnitRpcs,
  type HarnessParkedAnswer,
} from "@t3tools/contracts/harnessUnits";
import * as Effect from "effect/Effect";

import { UnitBoard } from "./UnitBoard.ts";

/**
 * Sends the owner's own message to a thread, as typing it there would. It is the owner's, so
 * it goes in untagged, unlike the supervisor's injected messages.
 */
export type DeliverOwnerMessage = (input: {
  readonly threadId: string;
  readonly text: string;
}) => Effect.Effect<void, { readonly message: string }>;

const MAX_ANSWER = 4000;

export function parkedAnswersMessage(
  ticket: string,
  answers: ReadonlyArray<HarnessParkedAnswer>,
): string {
  const lines = answers.map((entry, index) =>
    entry.answer === null
      ? `${index + 1}. ${entry.question}\n   Skipped: decide inside the plan or ask again in Part 3.`
      : `${index + 1}. ${entry.question}\n   Answer: ${entry.answer.trim()}`,
  );
  return `${ticket}: answers to the parked questions\n\n${lines.join("\n\n")}`;
}

const failure = (operation: string, reason: HarnessUnitError["reason"], detail: string) =>
  new HarnessUnitError({ operation, reason, detail });

export const harnessUnitRpcHandlers = (deliver: DeliverOwnerMessage) =>
  HarnessUnitRpcs.toLayer(
    Effect.gen(function* () {
      const board = yield* UnitBoard;
      const ticketBoard = (operation: string, ticket: string) =>
        board.board().pipe(
          Effect.mapError((error) => failure(operation, "unexpected", error.message)),
          Effect.map(
            (tickets) =>
              tickets.find((entry) => entry.ticket === ticket.trim().toUpperCase()) ?? null,
          ),
        );
      return HarnessUnitRpcs.of({
        [HARNESS_UNIT_WS_METHODS.ticket]: ({ ticket }) =>
          ticketBoard("ticket", ticket).pipe(
            Effect.map((found) => ({
              ticket: ticket.trim().toUpperCase(),
              coordinatorThreadId: found?.coordinatorThreadId ?? null,
              units: found?.units ?? [],
            })),
          ),
        [HARNESS_UNIT_WS_METHODS.answerParked]: Effect.fn("HarnessUnitRpcs.answerParked")(
          function* ({ ticket, answers }) {
            const code = ticket.trim().toUpperCase();
            if (
              answers.length === 0 ||
              answers.some((entry) => (entry.answer?.length ?? 0) > MAX_ANSWER)
            ) {
              return yield* failure(
                "answerParked",
                "invalid",
                "Send 1 or more answers, each under 4000 characters.",
              );
            }
            const found = yield* ticketBoard("answerParked", code);
            if (found === null) {
              return yield* failure(
                "answerParked",
                "no-coordinator",
                `${code} has no coordinator yet.`,
              );
            }
            yield* deliver({
              threadId: found.coordinatorThreadId,
              text: parkedAnswersMessage(code, answers),
            }).pipe(
              Effect.mapError((error) => failure("answerParked", "not-delivered", error.message)),
            );
            // Only once the coordinator has them: a failed send keeps the questions open.
            yield* board
              .answerParked(code)
              .pipe(
                Effect.mapError((error) => failure("answerParked", "unexpected", error.message)),
              );
            return { coordinatorThreadId: found.coordinatorThreadId };
          },
        ),
      });
    }),
  );
