import {
  HARNESS_UNIT_WS_METHODS,
  HarnessUnitError,
  HarnessUnitRpcs,
  type HarnessParkedAnswer,
  type HarnessUnitRow,
} from "@t3tools/contracts/harnessUnits";
import { ownerText, withoutTokens } from "@t3tools/shared/ownerText";
import * as Effect from "effect/Effect";

import { quoted } from "../tests/spelledOut.ts";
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

/**
 * It goes out as the owner's own words, so what agents wrote, a title or a question, stays inside a
 * line that the app begins.
 */
function parkedAnswersMessage(
  ticket: string,
  answers: ReadonlyArray<HarnessParkedAnswer>,
  units: ReadonlyArray<Pick<HarnessUnitRow, "id" | "title">>,
): string {
  const from = (unit: string | null) => {
    if (unit === null) return "the ticket's handoff";
    return quoted(ownerText(units.find(({ id }) => id === unit)?.title ?? unit));
  };
  let count = 0;
  const parts = [...Map.groupBy(answers, ({ unit }) => unit)].flatMap(([unit, its]) => [
    `From ${from(unit)}:`,
    ...its.map(({ question, answer }) => {
      count += 1;
      const asked = ownerText(question).replace(/\s+/gu, " ").trim();
      const said =
        answer === null
          ? "Skipped: decide inside the plan or ask again in Part 3."
          : `Answer: ${answer.trim()}`;
      return `${count}. ${asked}\n   ${said}`;
    }),
  ]);
  // It goes in as the owner's own message, so nothing an agent wrote may sign something off in it.
  return withoutTokens([`${ticket}: answers to the parked questions`, ...parts].join("\n\n"));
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
            // One from the handoff is on no board, so nothing here can say that it is answered.
            const isOpen = ({ unit, question }: HarnessParkedAnswer) =>
              unit === null ||
              found.units.some(({ id, parked }) => id === unit && parked.includes(question));
            if (!answers.some(isOpen)) {
              return yield* failure(
                "answerParked",
                "invalid",
                "These questions are not open any more. Look again.",
              );
            }
            yield* deliver({
              threadId: found.coordinatorThreadId,
              text: parkedAnswersMessage(code, answers, found.units),
            }).pipe(
              Effect.mapError((error) => failure("answerParked", "not-delivered", error.message)),
            );
            // Only once the coordinator has them: a failed send keeps the questions open.
            yield* board
              .answerParked(code, answers)
              .pipe(
                Effect.mapError((error) => failure("answerParked", "unexpected", error.message)),
              );
            return { coordinatorThreadId: found.coordinatorThreadId };
          },
        ),
      });
    }),
  );
