import { useLocale } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

import { localIsoDate } from "../tickets/ticketGroups";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { useSettingsHolds } from "../waiting/harnessWaitingData";
import { todayThreads } from "./todayModel";
import { TodayView } from "./TodayView";

export function TodayPage() {
  const locale = useLocale();
  const now = useNowMs();
  const { tickets, failure, refresh } = useTicketsToday(localIsoDate(now), { withOpen: true });
  const { waits, sessions } = todayThreads(useQuietThreadShells(), useSettingsHolds());
  const dayLabel = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);
  return (
    <TodayView
      dayLabel={dayLabel}
      waits={waits}
      sessions={sessions}
      tickets={tickets}
      ticketsFailure={failure}
      onRetryTickets={refresh}
    />
  );
}
