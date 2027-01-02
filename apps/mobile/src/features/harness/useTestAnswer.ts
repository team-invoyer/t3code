import { refusedAnswer, wasAnsweredElsewhere } from "@t3tools/client-runtime/harness/test-card";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TEST_ANSWERS,
  type HarnessTestAnswerInput,
  type HarnessTestAnswerResult,
} from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react-native";
import { useRef, useState } from "react";

type State =
  | { readonly kind: "open"; readonly error: string | null }
  | { readonly kind: "sending"; readonly label: string }
  | { readonly kind: "answered" };

/**
 * The owner's answer to one question about a test, which can put the test live. It goes out one at
 * a time; after one arrived all stay off, so give the component the question's id as its key.
 */
export function useTestAnswer(
  {
    environmentId,
    options,
    ...question
  }: Omit<HarnessTestAnswerInput, "label" | "text"> & {
    readonly environmentId: EnvironmentId;
    /** The words the question offers. */
    readonly options: ReadonlyArray<string>;
  },
  from: {
    readonly canAnswer: boolean;
    readonly send: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: HarnessTestAnswerInput;
    }) => Promise<AtomCommandResult<HarnessTestAnswerResult, unknown>>;
    readonly onAnswered: (label: string) => void;
    /** Another window or device was first. */
    readonly onAnsweredElsewhere?: () => void;
  },
): {
  /** The answer on its way. */
  readonly sending: string | null;
  /** Why the last one did not count. */
  readonly error: string | null;
  /** Null while no answer can be given. */
  readonly answer: ((label: string, text?: string) => void) | null;
} {
  const m = useMessages();
  const [state, setState] = useState<State>({ kind: "open", error: null });
  // Two taps can arrive before `sending` is drawn.
  const busy = useRef(false);

  const answer = (label: string, written = "") => {
    const text = label === HARNESS_TEST_ANSWERS.notRight ? written.trim() : null;
    if (busy.current || text === "" || !options.includes(label)) return;
    busy.current = true;
    setState({ kind: "sending", label });
    const settle = (result: AtomCommandResult<HarnessTestAnswerResult, unknown>) => {
      if (result._tag === "Success") {
        // Kept until the pull request's checks are through, it can still be replaced.
        busy.current = result.value.held !== true;
        setState(result.value.held === true ? { kind: "open", error: null } : { kind: "answered" });
        from.onAnswered(label);
        return;
      }
      if (wasAnsweredElsewhere(result)) {
        // Its answer may still be refused: until the question goes, this one can be given again.
        busy.current = false;
        setState({ kind: "open", error: null });
        from.onAnsweredElsewhere?.();
        return;
      }
      busy.current = false;
      setState({
        kind: "open",
        error: refusedAnswer(result, m),
      });
    };
    void from
      .send({ environmentId, input: { ...question, label, text } })
      .then(settle, (defect: unknown) => settle(AsyncResult.failure(Cause.die(defect))));
  };

  return {
    sending: state.kind === "sending" ? state.label : null,
    error: state.kind === "open" ? state.error : null,
    answer: from.canAnswer && state.kind === "open" ? answer : null,
  };
}
