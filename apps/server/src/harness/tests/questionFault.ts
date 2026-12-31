import {
  HARNESS_TEST_ANSWERS as A,
  type HarnessTestQuestionKind,
  waitsForComputer,
} from "@t3tools/contracts/harnessTests";
import { liveCommandsShownWhole, splitLiveCommands } from "@t3tools/shared/ownerText";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { testTokenIn } from "../steps/signoff.ts";
import { showsCommandsInOlder } from "./olderApp.ts";

const ANSWERS: Readonly<Record<HarnessTestQuestionKind, ReadonlyArray<string>>> = {
  "test-ok": [A.putLive, A.works, A.notLiveYet, A.urgent, A.notRight],
  "go-live": [A.goLive, A.notYet],
};

/** A label from another question of an agent's would tell the owner something that does not happen. */
export const isAnswer = (kind: HarnessTestQuestionKind, label: string): boolean =>
  ANSWERS[kind].includes(label) || (kind === "test-ok" && waitsForComputer(label) !== null);

interface Question {
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<string>;
}

/**
 * Why this question allows nothing, in one sentence; null for one that is in order. What the owner
 * allows is what they saw, and each answer means what its question says.
 */
export function questionFault({ header, question, options }: Question): string | null {
  const { commands } = splitLiveCommands(question);
  if (!liveCommandsShownWhole(commands)) {
    return "Not all of its commands can be shown: at most 20 lines of 1,000 characters, and nothing invisible.";
  }
  if (!showsCommandsInOlder(question)) {
    return "An older app does not show its commands word for word: in them or right beside them something reads as a sign-off token or as its old word for a test, or three backticks stand in one.";
  }
  const kind = testTokenIn(`${header}\n${question}`)?.kind;
  return kind === undefined || options.every((label) => isAnswer(kind, label))
    ? null
    : `It takes only these answers: ${ANSWERS[kind].map((label) => `“${label}”`).join(", ")}.`;
}

/** The AskUserQuestion tool's input, as far as it matters here. */
const Asked = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      header: Schema.optional(Schema.String),
      question: Schema.String,
      options: Schema.optional(Schema.Array(Schema.Struct({ label: Schema.String }))),
    }),
  ),
});
const decodeAsked = Schema.decodeUnknownOption(Asked);

/** What its chat is told when a question can't be put to the owner as it stands; null: it can. */
export function whyNotAsked(toolInput: unknown): string | null {
  const asked = Option.getOrUndefined(decodeAsked(toolInput))?.questions ?? [];
  for (const { header = "", question, options = [] } of asked) {
    const labels = options.map(({ label }) => label.trim());
    const fault = questionFault({ header, question: question.trim(), options: labels });
    if (fault !== null) {
      return `The question was not asked, and nothing is allowed. ${fault} Put that right and ask again.`;
    }
  }
  return null;
}
