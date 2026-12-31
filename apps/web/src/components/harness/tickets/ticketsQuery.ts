import { lastAnswer } from "@t3tools/client-runtime/harness/computers";
import { ticketCodeOf } from "@t3tools/client-runtime/harness/ticket-code";
import { refusesTickets } from "@t3tools/client-runtime/harness/ticket-detail";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { TICKET_WS_METHODS, type TicketSummary } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../../connection/runtime";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { environmentThreadShells } from "../../../state/threads";
import { computersAtom, invoyerReadersAtom } from "../computers";

const ticketsTodayRevision = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("environment-data:harness:tickets-today:revision"),
);

/** Changes when a ticket's first coordinator starts or its last one is archived. */
const openTicketsSignal = Atom.family((environmentId: EnvironmentId | null) =>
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

/** Whose list a day shows: this computer's, or with several the next one's while this one fails. */
export const ticketsReaderAtom = Atom.family(
  (input: { readonly date: string; readonly withOpen?: boolean }) =>
    Atom.make((get): EnvironmentId | null => {
      const readers = get(invoyerReadersAtom);
      const answers = readers.find(
        (environmentId) => get(ticketsTodayQuery({ environmentId, input }))._tag !== "Failure",
      );
      return answers ?? readers[0] ?? null;
    }).pipe(Atom.withLabel("environment-data:harness:tickets-reader")),
);

export interface KeptTickets {
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly readAt: number;
}

/**
 * The newest list a computer gave that is away now. It stays until the next one has answered: a
 * list that goes takes the windows that are open on it along.
 */
export const keptTicketsAtom = Atom.family(
  (input: { readonly date: string; readonly withOpen?: boolean }) =>
    Atom.make((get): KeptTickets | null => {
      const computers = get(computersAtom).filter(({ isOwn }) => isOwn !== false);
      // Nobody is there yet, as at a start: asking them all would only read the plan twice.
      if (!computers.some(({ connected }) => connected)) return null;
      return computers.reduce<KeptTickets | null>((newest, { environmentId, connected }) => {
        if (connected) return newest;
        const answer = get(ticketsTodayQuery({ environmentId, input }));
        if (answer._tag === "Failure" && refusesTickets(Cause.squash(answer.cause))) return newest;
        const read = answer._tag === "Failure" ? Option.getOrNull(answer.previousSuccess) : answer;
        return read?._tag === "Success" && read.timestamp > (newest?.readAt ?? -1)
          ? { tickets: read.value, readAt: read.timestamp }
          : newest;
      }, null);
    }).pipe(Atom.withLabel("environment-data:harness:kept-tickets")),
);

const NOTHING_ELSE: ReadonlyArray<TicketSummary> = [];

/** The unplanned tickets that are open on any computer, as each one knows only its own chats. */
export const alsoOpenAtom = Atom.family((date: string) =>
  Atom.make((get): ReadonlyArray<TicketSummary> => {
    const readers = get(invoyerReadersAtom);
    if (readers.length < 2) return NOTHING_ELSE;
    const open = new Map<string, TicketSummary>();
    for (const environmentId of readers) {
      const answer = get(ticketsTodayQuery({ environmentId, input: { date, withOpen: true } }));
      for (const ticket of Option.getOrElse(lastAnswer(answer), () => NOTHING_ELSE)) {
        if (ticket.planned === false && !open.has(ticket.code)) open.set(ticket.code, ticket);
      }
    }
    return [...open.values()];
  }).pipe(Atom.withLabel("environment-data:harness:also-open-tickets")),
);

/** Tickets that open or close anywhere: `coordinators` answers for every computer. */
export const everyOpenTicketsSignal = Atom.make((get) =>
  get(computersAtom)
    .map(({ environmentId }) => get(openTicketsSignal(environmentId)))
    .join(" "),
).pipe(Atom.withLabel("environment-data:harness:every-open-tickets-signal"));
