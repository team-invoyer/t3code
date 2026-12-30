import {
  localIsoDate,
  sidebarSessions,
  ticketSteps,
  todaySessions,
} from "@t3tools/client-runtime/harness/ticket-groups";
import { ownersChats } from "@t3tools/client-runtime/harness/next-steps";
import { useLocale } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

import { useAwayComputers, useChatSteps, useStepsAnswer } from "../steps/nextSteps";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { TodayView } from "./TodayView";

export function TodayPage() {
  const locale = useLocale();
  const now = useNowMs();
  const { tickets, failure, refresh } = useTicketsToday(localIsoDate(now), { withOpen: true });
  const shells = useQuietThreadShells();
  const steps = useChatSteps();
  const answer = useStepsAnswer();
  const away = useAwayComputers();
  const dayLabel = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);
  return (
    <TodayView
      dayLabel={dayLabel}
      answer={answer}
      away={away}
      chats={ownersChats(shells, steps).waiting}
      steps={ticketSteps(sidebarSessions(shells, steps))}
      sessions={todaySessions(shells, steps)}
      tickets={tickets}
      ticketsFailure={failure}
      onRetryTickets={refresh}
    />
  );
}
