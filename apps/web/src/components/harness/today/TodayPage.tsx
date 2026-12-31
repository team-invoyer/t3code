import { localIsoDate, todaySessions } from "@t3tools/client-runtime/harness/ticket-groups";
import { ownersChats } from "@t3tools/client-runtime/harness/next-steps";
import { useLocale } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

import { useListedComputers } from "../computers";
import { useAwayComputers, useChatSteps, useStepsAnswer, useTicketSteps } from "../steps/nextSteps";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { TodayView } from "./TodayView";

export function TodayPage() {
  const locale = useLocale();
  const now = useNowMs();
  const { tickets, failure, refresh } = useTicketsToday(localIsoDate(now), { withOpen: true });
  const shells = useQuietThreadShells();
  const steps = useChatSteps();
  const listed = useListedComputers();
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
      chats={ownersChats(shells, steps, listed).waiting}
      steps={useTicketSteps()}
      sessions={todaySessions(shells, steps, listed)}
      tickets={tickets}
      ticketsFailure={failure}
      onRetryTickets={refresh}
    />
  );
}
