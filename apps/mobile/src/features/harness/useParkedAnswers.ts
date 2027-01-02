import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { ParkedQuestion } from "@t3tools/client-runtime/harness/ticket-detail";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HarnessUnitError, type HarnessParkedAnswer } from "@t3tools/contracts/harnessUnits";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, useMessages } from "gt-react-native";
import { use } from "react";

/** The server refuses a longer one. */
export const PARKED_ANSWER_MAX = 4_000;

interface Draft {
  /** By question; null is a skipped one. */
  readonly answers: ReadonlyMap<string, string | null>;
  /** What the box holds, and for which question; null until the owner types. */
  readonly typed: { readonly key: string; readonly text: string } | null;
  readonly sending: boolean;
  readonly problem: string | null;
  /** Questions the chat got an answer to. As on the server, one repeated is not asked again. */
  readonly sent: ReadonlySet<string>;
}

const EMPTY: Draft = {
  answers: new Map(),
  typed: null,
  sending: false,
  problem: null,
  sent: new Set(),
};

/** By computer and ticket. Outlives the sheet, so swiping it away loses no answer. */
const draftsAtom = Atom.make<ReadonlyMap<string, Draft>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:harness:parked-drafts"),
);
const draftAtom = Atom.family((ticket: string) =>
  Atom.writable(
    (get) => get(draftsAtom).get(ticket) ?? EMPTY,
    (context, draft: Draft) =>
      context.set(draftsAtom, new Map(context.get(draftsAtom)).set(ticket, draft)),
  ).pipe(Atom.withLabel(`mobile:harness:parked-draft:${ticket}`)),
);

/** Forgets the answers for a computer that is removed. */
export function clearParkedAnswers(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
): void {
  const others = [...registry.get(draftsAtom)].filter(
    ([ticket]) => !ticket.startsWith(`${environmentId} `),
  );
  registry.set(draftsAtom, new Map(others));
}

interface Ticket {
  /** The ticket's own computer. */
  readonly environmentId: EnvironmentId;
  readonly code: string;
}
const draftOf = ({ environmentId, code }: Ticket) => draftAtom(`${environmentId} ${code}`);

const keyOf = ({ unit, question }: ParkedQuestion) => JSON.stringify([unit, question]);
const isUnitError = Schema.is(HarnessUnitError);

/** The questions that still need an answer from this phone, each once. */
const unsent = (questions: ReadonlyArray<ParkedQuestion>, sent: ReadonlySet<string>) =>
  [...new Map(questions.map((question) => [keyOf(question), question])).entries()].flatMap(
    ([key, question]) => (sent.has(key) ? [] : [question]),
  );

/** How many of a ticket's parked questions wait for the owner. */
export const useParkedCount = (ticket: Ticket, questions: ReadonlyArray<ParkedQuestion>): number =>
  unsent(questions, useAtomValue(draftOf(ticket)).sent).length;

/** The server may have told the chat and failed after that. */
const mayHaveArrived = (
  result: Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>,
) => {
  if (isAtomCommandOutcomeUnknown(result)) return true;
  const error = squashAtomCommandFailure(result);
  return isUnitError(error) && error.reason === "unexpected";
};

/**
 * A ticket's parked questions, one at a time. Their answers go in one message, only when every
 * question open now has one, and close the questions they name.
 */
export function useParkedAnswers(
  ticket: Ticket & { readonly questions: ReadonlyArray<ParkedQuestion> },
  from: {
    readonly canSend: boolean;
    readonly answerParked: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: {
        readonly ticket: string;
        readonly answers: ReadonlyArray<HarnessParkedAnswer>;
      };
    }) => Promise<AtomCommandResult<{ readonly coordinatorThreadId: string }, unknown>>;
    /** Gets the chat that the answers went to. */
    readonly onSent: (threadId: string) => void;
    /** Reads the questions again. */
    readonly reread: () => void;
  },
) {
  const m = useMessages();
  const registry = use(RegistryContext);
  const atom = draftOf(ticket);
  const draft = useAtomValue(atom);
  const questions = unsent(ticket.questions, draft.sent);
  const open = questions.filter((question) => !draft.answers.has(keyOf(question)));
  // The one being answered stays, whatever comes in front of it. With an answer to each, as when
  // an open one goes away, the last stays in view to send them.
  const current =
    open.find((question) => keyOf(question) === draft.typed?.key) ??
    open[0] ??
    questions.at(-1) ??
    null;
  const last = open.length <= 1;
  const key = current === null ? null : keyOf(current);
  const textOf = ({ typed, answers }: Draft) =>
    key === null ? "" : typed?.key === key ? typed.text : (answers.get(key) ?? "");

  const record = (skipped: boolean) => {
    const now = registry.get(atom);
    // A second tap can still be about the question before.
    if (key === null || now.sending || now.answers !== draft.answers) return;
    const answer = skipped ? null : textOf(now).trim();
    if (answer === "") return;
    const answers = new Map(now.answers).set(key, answer);
    if (!last) {
      registry.set(atom, { ...now, answers, typed: null, problem: null });
      return;
    }
    if (!from.canSend) return;
    registry.set(atom, { ...now, sending: true, problem: null });
    const settle = (
      result: AtomCommandResult<{ readonly coordinatorThreadId: string }, unknown>,
    ) => {
      // Its computer was removed meanwhile.
      if (!registry.get(atom).sending) return;
      if (result._tag === "Success") {
        registry.set(atom, {
          ...EMPTY,
          sent: new Set([...now.sent, ...questions.map(keyOf)]),
        });
        from.onSent(result.value.coordinatorThreadId);
        return;
      }
      // Every answer is as it was, so one more tap of the owner sends the same ones.
      const unknown = mayHaveArrived(result);
      registry.set(atom, {
        ...now,
        problem: unknown
          ? m(
              msg(
                "No usable answer came back. Look at the ticket’s chat before you send them again.",
              ),
            )
          : atomCommandFailureMessage(result, m),
      });
      from.reread();
    };
    void from
      .answerParked({
        environmentId: ticket.environmentId,
        input: {
          ticket: ticket.code,
          answers: questions.map((question) => ({
            unit: question.unit,
            question: question.question,
            answer: answers.get(keyOf(question)) ?? null,
          })),
        },
      })
      .then(settle, (defect: unknown) => settle(AsyncResult.failure(Cause.die(defect))));
  };
  const allowed = current !== null && !draft.sending && (!last || from.canSend);

  return {
    current,
    position: questions.length - Math.max(open.length, 1) + 1,
    total: questions.length,
    /** Its answer sends all of them. */
    last,
    sending: draft.sending,
    problem: current === null ? null : draft.problem,
    text: textOf(draft),
    setText: (text: string) => {
      const now = registry.get(atom);
      if (key !== null && !now.sending) registry.set(atom, { ...now, typed: { key, text } });
    },
    /** Null while there is nothing to send, or no way to. */
    answer: allowed && textOf(draft).trim() !== "" ? () => record(false) : null,
    skip: allowed ? () => record(true) : null,
  };
}
