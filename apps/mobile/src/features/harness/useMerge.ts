import { waitsForChecks } from "@t3tools/client-runtime/harness/ticket-detail";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  TicketMergeResult,
  TicketPullRequestHead,
  TicketsMergePullRequestInput,
  TicketsPullRequestInput,
} from "@t3tools/contracts/tickets";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { ENVIRONMENT_REQUEST_INTERRUPTED } from "../../state/query";

type Send<Input, Answer> = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<Answer, unknown>>;

export type MergeState =
  | { readonly kind: "reading" }
  | { readonly kind: "ready" | "merging"; readonly head: TicketPullRequestHead }
  /** `waits`: nothing is wrong, the pull request's checks still run. */
  | { readonly kind: "failed"; readonly message: string; readonly waits?: true }
  | { readonly kind: "merged" }
  /** Merged, but the chat that has to go on with shipping did not hear it. */
  | { readonly kind: "notTold" };

/**
 * The owner's merge of one pull request, on the computer its chat is on. It approves only what
 * `head` in `state` names: after any failure that has to be read, and shown, again.
 */
export function useMerge(
  {
    environmentId,
    ...pullRequest
  }: typeof TicketsPullRequestInput.Type & {
    readonly environmentId: EnvironmentId;
  },
  from: {
    readonly connected: boolean;
    readonly readHead: Send<typeof TicketsPullRequestInput.Type, TicketPullRequestHead>;
    readonly merge: Send<typeof TicketsMergePullRequestInput.Type, TicketMergeResult>;
    readonly recordVisit: () => void;
    readonly onMerged: () => void;
  },
): {
  readonly state: MergeState;
  /** Null while it can't be merged. */
  readonly merge: (() => void) | null;
  /** Null but after a failure. */
  readonly readAgain: (() => void) | null;
} {
  const m = useMessages();
  const [state, setState] = useState<MergeState>({ kind: "reading" });
  // Two taps can arrive before `merging` is drawn.
  const merging = useRef(false);

  const failed = (
    result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
    lost: string,
  ): MergeState => ({
    kind: "failed",
    message: isAtomCommandOutcomeUnknown(result) ? lost : atomCommandFailureMessage(result, m),
    ...(waitsForChecks(result.cause) && { waits: true }),
  });
  const read = () => {
    void from.readHead({ environmentId, input: pullRequest }).then((result) => {
      const answer: MergeState =
        result._tag === "Success"
          ? { kind: "ready", head: result.value }
          : failed(result, m(ENVIRONMENT_REQUEST_INTERRUPTED));
      // What is on screen never changes once it is there.
      setState((current) => (current.kind === "reading" ? answer : current));
    });
  };
  const readOnOpen = useEffectEvent(read);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the computer for the commit once, as the sheet opens
  useEffect(() => readOnOpen(), []);

  const merge = (head: TicketPullRequestHead) => {
    if (merging.current) return;
    merging.current = true;
    setState({ kind: "merging", head });
    void from.merge({ environmentId, input: { ...pullRequest, ...head } }).then((result) => {
      merging.current = false;
      if (result._tag !== "Success") {
        setState(
          failed(
            result,
            m(msg("The answer was lost. Look at the pull request before you try again.")),
          ),
        );
        return;
      }
      from.recordVisit();
      setState({ kind: result.value.told ? "merged" : "notTold" });
      if (result.value.told) from.onMerged();
    });
  };

  return {
    state,
    merge: from.connected && state.kind === "ready" ? () => merge(state.head) : null,
    readAgain:
      from.connected && state.kind === "failed"
        ? () => {
            setState({ kind: "reading" });
            read();
          }
        : null,
  };
}
