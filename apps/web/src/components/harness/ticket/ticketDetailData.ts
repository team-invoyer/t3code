import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { HarnessParkedAnswer, HarnessTicketUnits } from "@t3tools/contracts/harnessUnits";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";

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
});

/**
 * The ticket's units board and the answer command. `harnessUnits.*` is not in the WS group
 * until the coordinator wires it (U11a plan, wiring 1–3); until then there is no board.
 */
export interface TicketUnitsSource {
  readonly units: HarnessTicketUnits | null;
  readonly answerParked:
    | ((
        answers: ReadonlyArray<HarnessParkedAnswer>,
      ) => Promise<{ ok: true } | { ok: false; message: string }>)
    | null;
}

export const UNWIRED_TICKET_UNITS: TicketUnitsSource = { units: null, answerParked: null };
