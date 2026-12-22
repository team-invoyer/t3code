import { TicketError } from "@t3tools/contracts/tickets";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";

import { localIsoDate } from "./ticketGroups";
import { ticketsTodayQuery } from "./ticketsQuery";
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

/** `withOpen` adds the tickets with an open session that are not on the day's plan. */
export function useTicketsToday(date: string, { withOpen = false } = {}) {
  const environmentId = usePrimaryEnvironmentId();
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : ticketsTodayQuery({ environmentId, input: withOpen ? { date, withOpen } : { date } }),
  );
  return {
    tickets: query.data,
    failure: ticketsFailure(query),
    syncedAt: query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null,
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
