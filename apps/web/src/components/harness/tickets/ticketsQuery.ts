import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../../connection/runtime";
import { appAtomRegistry } from "../../../rpc/atomRegistry";

const ticketsTodayRevision = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("environment-data:harness:tickets-today:revision"),
);

/** Today's invoyer.cloud plan for one date; retried every minute, so an outage clears itself. */
export const ticketsTodayQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness:tickets-today",
  tag: TICKET_WS_METHODS.ticketsToday,
  refreshIntervalMs: 60_000,
  refreshTrigger: () => ticketsTodayRevision,
});

/** Reads every shown day's plan again, e.g. once the Invoyer token changed. */
export function refreshTicketsToday(): void {
  appAtomRegistry.update(ticketsTodayRevision, (revision) => revision + 1);
}
