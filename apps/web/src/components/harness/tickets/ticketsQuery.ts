import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";

import { connectionAtomRuntime } from "../../../connection/runtime";

/** Today's invoyer.cloud plan for one date; retried every minute, so an outage clears itself. */
export const ticketsTodayQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness:tickets-today",
  tag: TICKET_WS_METHODS.ticketsToday,
  refreshIntervalMs: 60_000,
});
