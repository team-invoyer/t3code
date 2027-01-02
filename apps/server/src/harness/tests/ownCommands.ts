import { splitLiveCommands } from "@t3tools/shared/ownerText";
import * as Effect from "effect/Effect";

import { HarnessGate } from "../gate/HarnessGate.ts";
import { isLiveChecked, type LiveStep } from "./LiveSteps.ts";
import { lastAbout, type TestQuestion } from "./testQuestions.ts";
import type { StoredTest } from "./TestStore.ts";

/**
 * It is merged, and commands that the ticket's own chat was to run are left: its chat still may run
 * them, or they wait for another answer. Nothing more of it is live then than the merge. Null when
 * nothing is left, or that stands in another computer's step.
 */
export const commandsHere = Effect.fn("HarnessTests.commandsHere")(function* (
  { ticket, record }: Pick<StoredTest, "ticket" | "record">,
  answered: ReadonlyArray<TestQuestion>,
  steps: ReadonlyArray<LiveStep>,
  isMerged: boolean,
): Effect.fn.Return<"run" | "wait" | null, never, HarnessGate> {
  if (!isMerged || record?.pullRequest == null || isLiveChecked(record.live)) return null;
  const last = lastAbout(answered, ticket, record);
  if (last?.token.kind !== "go-live") return null;
  if (splitLiveCommands(last.question.question).commands.length === 0) return null;
  const { answeredAt, askedAt, requestId } = last.asked;
  // Nobody goes on with one that was taken back.
  const isThere = steps.some(
    (step) => step.requestId === requestId && step.part === "all" && step.state !== "takenBack",
  );
  if (isThere) return null;
  // What is written down of the live version after the answer is the last word.
  const checkedAt = record.live?.at ?? null;
  if (checkedAt !== null && Date.parse(checkedAt) >= Date.parse(answeredAt ?? askedAt)) return null;
  const known = yield* (yield* HarnessGate).commandsLeft(ticket);
  if (known?.requestId !== requestId) return "wait";
  return known.left === 0 ? null : known.mayRun ? "run" : "wait";
});
