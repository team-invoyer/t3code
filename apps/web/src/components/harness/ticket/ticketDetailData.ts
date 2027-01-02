import { postCommentOnce, setStageForSure } from "@t3tools/client-runtime/harness/ticket-detail";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  HARNESS_UNIT_WS_METHODS,
  type HarnessParkedAnswer,
  type HarnessTicketUnits,
} from "@t3tools/contracts/harnessUnits";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";
import { getMessages } from "gt-react";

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
  execute: postCommentOnce(getMessages),
});

export const ticketLooksRight = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:tickets:looks-right",
  tag: TICKET_WS_METHODS.ticketsSetStage,
  execute: setStageForSure,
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
