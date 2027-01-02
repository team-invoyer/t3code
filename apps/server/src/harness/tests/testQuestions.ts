import type { HarnessAskedQuestions } from "@t3tools/contracts/harnessQuestions";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import {
  answerPutsLive,
  HARNESS_TEST_ANSWERS,
  type HarnessTest,
  type HarnessTestNotLive,
  type HarnessTestRecord,
  waitsForComputer,
} from "@t3tools/contracts/harnessTests";
import { splitLiveCommands } from "@t3tools/shared/ownerText";
import * as Effect from "effect/Effect";

import { listAskedQuestions } from "../questions/askedQuestions.ts";
import { testTokenIn, type TestToken } from "../steps/signoff.ts";
import { hasCommands } from "./liveWay.ts";
import { notLiveIn } from "./notLive.ts";

// The questions about a test, from the server's own requests. They say what the owner was asked
// and what they answered; the record only says what an agent wrote.

export interface TestQuestion {
  readonly asked: HarnessAskedQuestions;
  readonly question: HarnessAskedQuestions["questions"][number];
  readonly token: TestToken;
}

const TEST_OK = "test-ok";
const TOKENS = [TEST_OK, "go-live"];

/** One question alone names what it is about; beside another one a click could mean either. */
const aboutTest = (asked: HarnessAskedQuestions): ReadonlyArray<TestQuestion> => {
  const [question] = asked.questions;
  if (question === undefined || asked.questions.length > 1) return [];
  const token = testTokenIn(`${question.header}\n${question.question}`);
  return token === null ? [] : [{ asked, question, token }];
};

/** Every open question about a test, the newest first. */
export const openTestQuestions = Effect.suspend(() =>
  listAskedQuestions({ contains: TOKENS, pending: true }),
).pipe(Effect.map(({ rows }) => rows.flatMap(aboutTest)));

export const testQuestion = Effect.fn("HarnessTests.question")(function* (
  requestId: RuntimeRequestId,
) {
  const { rows } = yield* listAskedQuestions({ requestId });
  return rows.flatMap(aboutTest)[0] ?? null;
});

/** The answered ones, the last answer first: several are open at once, and answered in any order. */
const lastAnswerFirst = (rows: ReadonlyArray<HarnessAskedQuestions>) =>
  rows
    .filter(({ status }) => status === "answered")
    .toSorted((left, right) => (right.answeredAt ?? "").localeCompare(left.answeredAt ?? ""));

/** Every question about a test that was answered, the last answer first. */
export const answeredTestQuestions = Effect.suspend(() =>
  listAskedQuestions({ contains: TOKENS }),
).pipe(Effect.map(({ rows }) => lastAnswerFirst(rows).flatMap(aboutTest)));

/** Whether the owner was ever asked about a test of this ticket, whatever became of it. */
export const wasAskedAbout = (ticket: string) =>
  Effect.map(listAskedQuestions({ contains: TOKENS }), ({ rows }) =>
    rows.some((asked) => asked.ticketCode === ticket && aboutTest(asked).length > 0),
  );

type Content = Pick<HarnessTestRecord, "tree" | "commit">;
export const lastAbout = (
  answered: ReadonlyArray<TestQuestion>,
  ticket: string,
  content: Content,
) =>
  answered.find(({ asked, token }) => asked.ticketCode === ticket && asksAbout(token, content)) ??
  null;

/** The question about this content that the owner answered last, the first or the second one. */
export const answeredLast = (ticket: string, content: Content) =>
  Effect.map(answeredTestQuestions, (answered) => lastAbout(answered, ticket, content));

const ACCEPTS: ReadonlySet<string> = new Set([
  HARNESS_TEST_ANSWERS.putLive,
  HARNESS_TEST_ANSWERS.works,
  HARNESS_TEST_ANSWERS.notLiveYet,
  HARNESS_TEST_ANSWERS.urgent,
]);

/** What the owner's last answer about a content comes to. */
export type OwnersWord =
  /** It is merged at once with that answer. */
  | "goesLive"
  /** It works, and what comes next is up to the chat or another computer. */
  | "works"
  /** It works, but the owner does not want it live yet. */
  | "parked"
  | "notRight";

/** Whether the owner's last answer about this content was to the second question. */
export const wasSecond = (
  answered: ReadonlyArray<TestQuestion>,
  ticket: string,
  record: Content,
): boolean => lastAbout(answered, ticket, record)?.token.kind === "go-live";

/** Of a step of another computer's; `byApp`: the app gave it up. */
interface TakenBack {
  readonly state: string;
  readonly requestId: string;
  readonly byApp?: true;
}
/** The step with which the owner took back themselves what they said last, at whichever test. */
const takenBackIn = <S extends TakenBack>(
  steps: ReadonlyArray<S>,
  last: TestQuestion,
): S | undefined =>
  steps.find(
    ({ byApp, requestId, state }) =>
      state === "takenBack" && byApp !== true && requestId === last.asked.requestId,
  );

/** Null before the first answer, and after one that is none of the question's. */
export function ownersWord(
  answered: ReadonlyArray<TestQuestion>,
  ticket: string,
  record: Pick<HarnessTestRecord, "tree" | "commit" | "risky" | "liveJob">,
  steps: ReadonlyArray<TakenBack>,
): OwnersWord | null {
  const last = lastAbout(answered, ticket, record);
  const label = last?.asked.answers?.[last.question.id];
  if (last === null || label === undefined) return null;
  // Said with a button of its own, which is no answer to a question.
  if (takenBackIn(steps, last) !== undefined) return "parked";
  const hasSecond = record.risky || hasCommands(splitLiveCommands(last.question.question), record);
  if (answerPutsLive(last.token.kind, label, hasSecond)) return "goesLive";
  if (label === HARNESS_TEST_ANSWERS.notYet || label === HARNESS_TEST_ANSWERS.notLiveYet) {
    return "parked";
  }
  if (label.startsWith(HARNESS_TEST_ANSWERS.notRight)) return "notRight";
  return ACCEPTS.has(label) || waitsForComputer(label) !== null ? "works" : null;
}

/** Tested, and what comes next hangs on what the owner says or said last. */
export const waitsForOwner = ({ state }: Pick<HarnessTest, "state">) =>
  state === "ready" || state === "accepted";

/**
 * How the ticket's last question ended, while that is still how its test stands: it was about this
 * content, and nothing was tested anew or went live since. `answered` is of every ticket, newest first.
 */
function lastEnd(
  answered: ReadonlyArray<TestQuestion>,
  test: Pick<HarnessTest, "ticket" | "state" | "record">,
) {
  const { ticket, record } = test;
  if (record === null || !waitsForOwner(test)) return null;
  const last = answered.find(({ asked }) => asked.ticketCode === ticket);
  const answer = last?.asked.answers?.[last.question.id];
  if (last === undefined || answer === undefined || !asksAbout(last.token, record)) return null;
  const since = last.asked.answeredAt ?? last.asked.askedAt;
  return Date.parse(record.startedAt) > Date.parse(since) ? null : { answer, since };
}

/** Why the owner's OK put nothing live. */
export function endedNotLive(...about: Parameters<typeof lastEnd>): HarnessTestNotLive | null {
  const last = lastEnd(...about);
  const ended = notLiveIn(last?.answer);
  if (last === null || ended === null) return null;
  const { reason, text, next } = ended;
  return { reason, text, next, since: last.since };
}

/** What the owner answered last about this content; null when the app ended that question itself. */
export function lastSaid(
  answered: ReadonlyArray<TestQuestion>,
  { ticket, record }: Pick<HarnessTest, "ticket" | "record">,
  steps: ReadonlyArray<TakenBack & { readonly since: string }>,
): NonNullable<HarnessTest["answered"]> | null {
  const last = record === null ? null : lastAbout(answered, ticket, record);
  const label = last?.asked.answers?.[last.question.id];
  if (last === null || label === undefined || notLiveIn(label) !== null) return null;
  const { answeredAt, askedAt } = last.asked;
  // Taken back with a button of its own: that is what they said last.
  const takenBack = takenBackIn(steps, last);
  if (takenBack !== undefined) {
    return { label: HARNESS_TEST_ANSWERS.notLiveYet, at: takenBack.since };
  }
  const { notRight } = HARNESS_TEST_ANSWERS;
  return { label: label.startsWith(notRight) ? notRight : label, at: answeredAt ?? askedAt };
}

/** The owner said so, and its chat may not have written it down yet. */
export const isNotRight = (...about: Parameters<typeof lastEnd>): boolean =>
  lastEnd(...about)?.answer.startsWith(HARNESS_TEST_ANSWERS.notRight) === true;

const NOT_A_HOLE = "not-a-hole";
const NO_HOLE =
  /(?<![\w-])not-a-hole\s+(?<run>[0-9a-f]{8})\s+(?<finding>[1-9]\d{0,3}-[0-9a-f]{8})(?![\w-])/gu;

/** Whether the owner's last word on each finding that was put aside is that it is no hole. */
export const saidNoHole = Effect.fn("HarnessTests.saidNoHole")(function* (
  ticket: string,
  { run, aside }: { readonly run: string; readonly aside: ReadonlyArray<string> },
) {
  if (aside.length === 0) return true;
  const { rows } = yield* listAskedQuestions({ contains: [NOT_A_HOLE] });
  const last = new Map<string, string | undefined>();
  for (const { answers, questions, ticketCode } of lastAnswerFirst(rows)) {
    const [question] = questions;
    if (question === undefined || questions.length > 1) continue;
    if (ticketCode !== ticket) continue;
    const about = Array.from(question.question.matchAll(NO_HOLE), ({ groups }) => groups!);
    const [only] = about;
    if (only === undefined || about.length > 1 || only["run"] !== run) continue;
    const finding = only["finding"]!;
    if (!last.has(finding)) last.set(finding, answers?.[question.id]);
  }
  return aside.every((finding) => last.get(finding) === "Not a hole");
});

/** Whether a question is about the content this record shows. */
export const asksAbout = (
  token: TestToken,
  { tree, commit }: Pick<HarnessTestRecord, "tree" | "commit">,
): boolean =>
  token.kind === "test-ok"
    ? tree !== null && tree.startsWith(token.tree)
    : commit !== null && commit.startsWith(token.sha);

/** The owner's last answer about this content when it was that it works, else null. */
export const acceptedWith = Effect.fn("HarnessTests.acceptedWith")(function* (
  ticket: string,
  record: Pick<HarnessTestRecord, "tree" | "commit">,
) {
  const { rows } = yield* listAskedQuestions({ contains: TEST_OK });
  const last = lastAnswerFirst(rows)
    .flatMap(aboutTest)
    .find(
      ({ asked, token }) =>
        asked.ticketCode === ticket && token.kind === "test-ok" && asksAbout(token, record),
    );
  const label = last?.asked.answers?.[last.question.id] ?? null;
  return label !== null && (ACCEPTS.has(label) || waitsForComputer(label) !== null) ? label : null;
});
