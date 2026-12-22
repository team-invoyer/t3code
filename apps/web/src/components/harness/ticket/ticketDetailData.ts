import { isLostTransportCause, requestGuarded } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  HARNESS_UNIT_WS_METHODS,
  type HarnessParkedAnswer,
  type HarnessTicketUnits,
} from "@t3tools/contracts/harnessUnits";
import { TICKET_WS_METHODS, type TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";

export const ticketDetailQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:tickets:get",
  tag: TICKET_WS_METHODS.ticketsGet,
  staleTimeMs: 30_000,
  idleTtlMs: 5 * 60_000,
});

export const ticketCommentsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:tickets:comments",
  tag: TICKET_WS_METHODS.ticketsComments,
  staleTimeMs: 30_000,
  idleTtlMs: 5 * 60_000,
});

export const ticketPostComment = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:tickets:post-comment",
  tag: TICKET_WS_METHODS.ticketsPostComment,
  // Invoyer may hold a comment whose answer was lost: called "not posted", it would go out twice.
  execute: (input) =>
    requestGuarded(TICKET_WS_METHODS.ticketsPostComment, input).pipe(
      Effect.catchCauseIf(
        (cause) => isLostTransportCause(cause) || Cause.hasDies(cause),
        () =>
          Effect.map(
            Effect.promise(() => getMessages()),
            (m) =>
              ({
                outcome: "not_confirmed",
                message: m(msg("No usable answer came back.")),
                code: input.code,
              }) satisfies TicketWriteResult,
          ),
      ),
    ),
});

export const ticketPullRequestHead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:tickets:pull-request-head",
  tag: TICKET_WS_METHODS.ticketsPullRequestHead,
});

export const ticketMergePullRequest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:tickets:merge-pull-request",
  tag: TICKET_WS_METHODS.ticketsMergePullRequest,
});

export const ticketUnitsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-units:ticket",
  tag: HARNESS_UNIT_WS_METHODS.ticket,
  staleTimeMs: 15_000,
});

export const ticketAnswerParked = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-units:answer-parked",
  tag: HARNESS_UNIT_WS_METHODS.answerParked,
});

/** The ticket's units board and the answer command; null while the board loads or fails. */
export interface TicketUnitsSource {
  readonly units: HarnessTicketUnits | null;
  readonly answerParked:
    | ((
        answers: ReadonlyArray<HarnessParkedAnswer>,
      ) => Promise<{ ok: true } | { ok: false; message: string }>)
    | null;
}
