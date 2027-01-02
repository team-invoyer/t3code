import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { refusedAnswer, wasAnsweredElsewhere } from "@t3tools/client-runtime/harness/test-card";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TEST_ANSWERS,
  type HarnessTestAnswerInput,
  type HarnessTestAnswerResult,
} from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";
import { use } from "react";

import type { TakeBack } from "./LiveStepNotice";
import { changeRemark, remarkAtom, tooLateAtom } from "./remarks";

export type SendTestAnswer = (
  input: HarnessTestAnswerInput,
) => Promise<AtomCommandResult<HarnessTestAnswerResult, unknown>>;

interface Answering {
  /** After one arrived all stay off. */
  readonly state: "open" | "sending" | "answered";
  /** The answer on its way. */
  readonly label: string | null;
  /** Why the last one did not count, about the record of that `revision`. */
  readonly refused: { readonly text: string; readonly revision: string } | null;
  /** The last one waits for checks; the test's row says so a moment later. */
  readonly isKept: boolean;
  /** Of a yes that waits for checks. `said`: what the server says to it. */
  readonly takeBack: "going" | { readonly said: string | null } | null;
}

/** By computer and question: the Testing tab, the chat's card and a record written anew go on with one answer. */
const answeringAtoms = Atom.family((key: string) =>
  Atom.make<Answering>({
    state: "open",
    label: null,
    refused: null,
    isKept: false,
    takeBack: null,
  }).pipe(Atom.keepAlive, Atom.withLabel(`harness-tests:answering:${key}`)),
);
const answeringAtom = (environmentId: EnvironmentId, requestId: RuntimeRequestId) =>
  answeringAtoms(`${environmentId} ${requestId}`);

/** The owner's answer to one question about a test, which can put the test live. One at a time. */
export function useTestAnswer(
  {
    environmentId,
    ...question
  }: Omit<HarnessTestAnswerInput, "label" | "text"> & { readonly environmentId: EnvironmentId },
  revision: string,
  /** Both null while nothing can be sent. */
  send: SendTestAnswer | null,
  takeBack: TakeBack | null,
): {
  readonly writing: boolean;
  readonly text: string;
  readonly sending: string | null;
  readonly error: string | null;
  readonly answer: ((label: string) => void) | null;
  readonly write: (next: { readonly text?: string; readonly writing?: boolean }) => void;
  readonly isKept: boolean;
  /** Takes a yes back that still waits for checks; null while that can't be done. */
  readonly takeBack: (() => void) | null;
  readonly takenBack: { readonly said: string | null } | null;
} {
  const m = useMessages();
  const registry = use(RegistryContext);
  const atom = answeringAtom(environmentId, question.requestId);
  const remark = remarkAtom(environmentId, question.ticket);
  const tooLate = tooLateAtom(environmentId, question.ticket);
  const { isKept, label: sending, refused, state, takeBack: taking } = useAtomValue(atom);
  const { asked, text, writing } = useAtomValue(remark);
  const change = (next: Partial<Answering>) =>
    registry.set(atom, { ...registry.get(atom), ...next });
  const refuse = (words: string) => ({ refused: { text: words, revision } });

  const answer = (label: string) => {
    const isRemark = label === HARNESS_TEST_ANSWERS.notRight;
    const words = isRemark ? registry.get(remark).text.trim() : null;
    if (send === null || registry.get(atom).state !== "open") return;
    change({ state: "sending", label, refused: null, isKept: false, takeBack: null });
    registry.set(tooLate, null);
    // Their words stay, but not in an open field over an answer that says otherwise.
    if (!isRemark) changeRemark(registry, remark, { asked: null, writing: false });
    const settle = (result: AtomCommandResult<HarnessTestAnswerResult, unknown>) => {
      if (result._tag !== "Success") {
        if (wasAnsweredElsewhere(result)) return change({ state: "open", label: null });
        return change({ state: "open", label: null, ...refuse(refusedAnswer(result, m)) });
      }
      if (isRemark) changeRemark(registry, remark, { text: "", writing: false });
      // Kept until the pull request's checks are through, it can still be replaced.
      const held = result.value.held === true;
      change({ state: held ? "open" : "answered", label: null, isKept: held });
    };
    void send({ ...question, label, text: words }).then(settle, (defect: unknown) =>
      settle(AsyncResult.failure(Cause.die(defect))),
    );
  };

  const takeItBack = () => {
    if (takeBack === null || registry.get(atom).takeBack === "going") return;
    change({ takeBack: "going", refused: null });
    registry.set(tooLate, null);
    const settle = (result: Awaited<ReturnType<TakeBack>>) => {
      const isTaken = result._tag === "Success";
      change({ isKept: false, takeBack: isTaken ? { said: result.value.said ?? null } : null });
      if (isTaken) return;
      const text = atomCommandFailureMessage(result, m);
      registry.set(tooLate, { text, run: question.run, asked: question.requestId });
    };
    void takeBack().then(settle, (defect: unknown) =>
      settle(AsyncResult.failure(Cause.die(defect))),
    );
  };

  return {
    isKept,
    writing: writing && asked === question.requestId,
    text,
    sending,
    error: refused?.revision === revision ? refused.text : null,
    answer: send !== null && state === "open" ? answer : null,
    write: (next) => changeRemark(registry, remark, { ...next, asked: question.requestId }),
    takeBack: takeBack === null || taking === "going" ? null : takeItBack,
    takenBack: taking === "going" ? null : taking,
  };
}
