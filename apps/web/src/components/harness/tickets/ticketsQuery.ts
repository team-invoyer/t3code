import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../../connection/runtime";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { environmentThreadShells } from "../../../state/threads";
import { ticketCodeOf } from "../shell/sidebarSessions";

const ticketsTodayRevision = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("environment-data:harness:tickets-today:revision"),
);

/** Changes when a ticket's first coordinator starts or its last one is archived. */
export const openTicketsSignal = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    [
      ...new Set(
        get(environmentThreadShells.quietThreadShellsAtom).flatMap((shell) =>
          shell.environmentId === environmentId &&
          shell.archivedAt === null &&
          isListedThreadLineage(shell.lineage)
            ? (ticketCodeOf(shell) ?? [])
            : [],
        ),
      ),
    ]
      .toSorted()
      .join(),
  ).pipe(Atom.withLabel("environment-data:harness:open-tickets-signal")),
);

/** Today's invoyer.cloud plan for one date; retried every minute, so an outage clears itself. */
export const ticketsTodayQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness:tickets-today",
  tag: TICKET_WS_METHODS.ticketsToday,
  refreshIntervalMs: 60_000,
  refreshTrigger: ({ environmentId, input }) =>
    input.withOpen === true
      ? Atom.make((get) => `${get(ticketsTodayRevision)} ${get(openTicketsSignal(environmentId))}`)
      : ticketsTodayRevision,
});

/** Reads every shown day's plan again, e.g. once the Invoyer token changed. */
export function refreshTicketsToday(): void {
  appAtomRegistry.update(ticketsTodayRevision, (revision) => revision + 1);
}
