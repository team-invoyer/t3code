import { useLocale } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

import { sidebarSessions } from "../shell/sidebarSessions";
import { ownersChats, useChatSteps, useStepsAnswer } from "../steps/nextSteps";
import { localIsoDate } from "../tickets/ticketGroups";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { todaySessions, ticketSteps } from "./todayModel";
import { TodayView } from "./TodayView";

export function TodayPage() {
  const locale = useLocale();
  const now = useNowMs();
  const { tickets, failure, refresh } = useTicketsToday(localIsoDate(now), { withOpen: true });
  const shells = useQuietThreadShells();
  const steps = useChatSteps();
  const answer = useStepsAnswer();
  const dayLabel = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);
  return (
    <TodayView
      dayLabel={dayLabel}
      answer={answer}
      chats={ownersChats(shells, steps).waiting}
      steps={ticketSteps(sidebarSessions(shells, steps))}
      sessions={todaySessions(shells, steps)}
      tickets={tickets}
      ticketsFailure={failure}
      onRetryTickets={refresh}
    />
  );
}
