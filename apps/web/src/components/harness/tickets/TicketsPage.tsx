import { useAtomValue } from "@effect/atom-react";
import { refusesTickets } from "@t3tools/client-runtime/harness/ticket-detail";
import { localIsoDate } from "@t3tools/client-runtime/harness/ticket-groups";
import { TicketError, type TicketSummary } from "@t3tools/contracts/tickets";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";

import {
  alsoOpenAtom,
  type KeptTickets,
  keptTicketsAtom,
  ticketsReaderAtom,
  ticketsTodayQuery,
} from "./ticketsQuery";
import { TicketsView, type TicketsFailure } from "./TicketsView";

const isTicketError = Schema.is(TicketError);

/** A refused request is Invoyer's answer; anything else means it could not be reached. */
function ticketsFailure(
  query: Pick<EnvironmentQueryView<unknown, unknown>, "error" | "failure">,
): TicketsFailure | null {
  if (query.error === null) return null;
  const refused = isTicketError(query.failure) && query.failure.reason !== "unreachable";
  return { unreachable: !refused, message: query.error };
}

const NO_TICKETS = Atom.make((): ReadonlyArray<TicketSummary> => []);
const NOTHING_KEPT = Atom.make((): KeptTickets | null => null);

/** `withOpen` adds the tickets with an open session that are not on the day's plan. */
export function useTicketsToday(date: string, { withOpen = false } = {}) {
  const input = withOpen ? { date, withOpen } : { date };
  const environmentId = useAtomValue(ticketsReaderAtom(input));
  const query = useEnvironmentQuery(
    environmentId === null ? null : ticketsTodayQuery({ environmentId, input }),
  );
  const own = refusesTickets(query.failure) ? null : query.data;
  const kept = useAtomValue(own === null ? keptTicketsAtom(input) : NOTHING_KEPT);
  const tickets = own ?? kept?.tickets ?? null;
  const readAt = kept?.readAt ?? (own === null ? 0 : query.dataUpdatedAt);
  const alsoOpen = useAtomValue(withOpen ? alsoOpenAtom(date) : NO_TICKETS);
  const listed = new Set(tickets?.map(({ code }) => code));
  const elsewhere = alsoOpen.filter(({ code }) => !listed.has(code));
  return {
    tickets: tickets === null || elsewhere.length === 0 ? tickets : [...tickets, ...elsewhere],
    failure: ticketsFailure(query),
    syncedAt: readAt > 0 ? readAt : null,
    refresh: query.refresh,
  };
}

/** Now, to the minute; the minute tick also turns the day over at midnight. */
export function useNowMs(): number {
  return Date.parse(`${useNowMinute()}:00Z`);
}

export function TicketsPage() {
  const today = localIsoDate(useNowMs());
  const [date, setDate] = useState(today);
  const { tickets, failure, syncedAt, refresh } = useTicketsToday(date);
  return (
    <TicketsView
      date={date}
      today={today}
      tickets={tickets}
      failure={failure}
      syncedAt={syncedAt}
      onDateChange={setDate}
      onRefresh={refresh}
    />
  );
}
