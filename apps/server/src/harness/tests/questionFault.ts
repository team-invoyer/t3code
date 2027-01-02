import {
  HARNESS_TEST_ANSWERS as A,
  type HarnessTestQuestionKind,
  waitsForComputer,
} from "@t3tools/contracts/harnessTests";
import {
  LIVE_COMMANDS_LINE,
  liveCommandsShownWhole,
  ownerText,
  splitLiveCommands,
} from "@t3tools/shared/ownerText";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { besideItsToken, testTokenIn, whyNoSignOff } from "../steps/signoff.ts";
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
  /** What else stands beside the answers. */
  readonly notes?: ReadonlyArray<string>;
}

/**
 * Why this question allows nothing, in one sentence; null for one that is in order. What the owner
 * allows is what they saw, and each answer means what its question says.
 */
export function questionFault(asked: Question): string | null {
  const { header, question, options, notes = [] } = asked;
  const { commands } = splitLiveCommands(question);
  if (!liveCommandsShownWhole(commands)) {
    return "Not all of its commands can be shown: at most 20 lines of 1,000 characters, and nothing invisible.";
  }
  const shown = splitLiveCommands(ownerText(question)).commands;
  if (
    shown.length !== commands.length ||
    shown.some((command, at) => command !== commands[at]) ||
    splitLiveCommands(question).besides.includes(LIVE_COMMANDS_LINE)
  ) {
    return `Its commands can't be shown in their own box: “${LIVE_COMMANDS_LINE}” stands once, on a line of its own, with each command on a line below it behind two spaces.`;
  }
  if (!showsCommandsInOlder(question)) {
    return "An older app does not show its commands word for word: in them or right beside them something reads as a sign-off token or as its old word for a test, or three backticks stand in one.";
  }
  for (const text of [besideItsToken(question), header, ...options, ...notes]) {
    const why = whyNoSignOff(text);
    if (why !== null) return why;
  }
  const kind = testTokenIn(question)?.kind;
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
      options: Schema.optional(
        Schema.Array(
          Schema.Struct({
            label: Schema.String,
            description: Schema.optional(Schema.Unknown),
            preview: Schema.optional(Schema.Unknown),
          }),
        ),
      ),
    }),
  ),
});
const decodeAsked = Schema.decodeUnknownOption(Asked);

/** What its chat is told when a question can't be put to the owner as it stands; null: it can. */
export function whyNotAsked(toolInput: unknown): string | null {
  const asked = Option.getOrUndefined(decodeAsked(toolInput))?.questions ?? [];
  for (const { header = "", question, options = [] } of asked) {
    const labels = options.map(({ label }) => label.trim());
    const notes = options.flatMap(({ description, preview }) =>
      [description, preview].filter((note) => typeof note === "string"),
    );
    const fault = questionFault({ header, question: question.trim(), options: labels, notes });
    if (fault !== null) {
      return `The question was not asked, and nothing is allowed. ${fault} Put that right and ask again.`;
    }
  }
  return null;
}
