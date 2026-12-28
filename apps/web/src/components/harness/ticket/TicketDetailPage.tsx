import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TicketDetail, TicketSummary } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import { T } from "gt-react";
import { useEffect, useRef } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { localIsoDate } from "../tickets/ticketGroups";
import { TicketSessionButton, useTicketCoordinators } from "../tickets/TicketSessionButton";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { refreshTicketsToday } from "../tickets/ticketsQuery";
import type { PostOutcome } from "./TicketRail";
import { TicketDetailView } from "./TicketDetailView";
import {
  ticketCommentsQuery,
  ticketDetailQuery,
  ticketAnswerParked,
  ticketPostComment,
  ticketUnitsQuery,
  type TicketUnitsSource,
} from "./ticketDetailData";

const causeMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

/** Refreshes today's cached lists once per fresh detail whose stage one of them does not show yet. */
export function useTodayListStageSync(
  detail: TicketDetail | null,
  todayTickets: ReadonlyArray<TicketSummary> | null | undefined,
  refreshToday: () => void,
) {
  const syncedFor = useRef<TicketDetail | null>(null);
  const stale =
    todayTickets?.some(
      (ticket) => ticket.code === detail?.code && ticket.stage !== detail.stage,
    ) === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the day plan, an external cache, when a fresh detail shows another stage
  useEffect(() => {
    // Once per detail fetch: a list that stays stale must not refetch in a loop.
    if (!stale || syncedFor.current === detail) return;
    syncedFor.current = detail;
    refreshToday();
  }, [stale, detail, refreshToday]);
}

export function TicketDetailPage({ code }: { readonly code: string }) {
  const environmentId = usePrimaryEnvironmentId();
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        {environmentId === null ? (
          <>
            <HarnessTopBar title={code} />
            <HarnessContentCard>
              <T>
                <p className="text-harness-nav text-label-secondary">Connecting…</p>
              </T>
            </HarnessContentCard>
          </>
        ) : (
          <TicketDetailLoaded code={code} environmentId={environmentId} />
        )}
      </div>
    </SidebarInset>
  );
}

function TicketDetailLoaded(props: {
  readonly code: string;
  readonly environmentId: EnvironmentId;
}) {
  const detailAtom = ticketDetailQuery({
    environmentId: props.environmentId,
    input: { code: props.code },
  });
  const commentsAtom = ticketCommentsQuery({
    environmentId: props.environmentId,
    input: { code: props.code },
  });
  const detail = useAtomValue(detailAtom);
  const comments = useAtomValue(commentsAtom);
  const refreshComments = useAtomRefresh(commentsAtom);
  const postComment = useAtomCommand(ticketPostComment, { reportFailure: false });
  const unitsAtom = ticketUnitsQuery({
    environmentId: props.environmentId,
    input: { ticket: props.code },
  });
  const unitsResult = useAtomValue(unitsAtom);
  const refreshUnits = useAtomRefresh(unitsAtom);
  const answer = useAtomCommand(ticketAnswerParked, { reportFailure: false });
  const units: TicketUnitsSource = {
    units: unitsResult._tag === "Success" ? unitsResult.value : null,
    answerParked:
      unitsResult._tag === "Success"
        ? async (answers) => {
            const result = await answer({
              environmentId: props.environmentId,
              input: { ticket: props.code, answers },
            });
            if (result._tag !== "Success")
              return { ok: false, message: causeMessage(result.cause) };
            refreshUnits();
            return { ok: true };
          }
        : null,
  };

  const onPost = async (text: string): Promise<PostOutcome> => {
    const result = await postComment({
      environmentId: props.environmentId,
      input: { code: props.code, text },
    });
    if (result._tag !== "Success") return { kind: "failed", message: causeMessage(result.cause) };
    refreshComments();
    return result.value.outcome === "confirmed"
      ? { kind: "confirmed" }
      : { kind: "not-confirmed", message: result.value.message };
  };

  const coordinators = useTicketCoordinators();
  const ticket = detail._tag === "Success" ? detail.value : null;
  const date = localIsoDate(useNowMs());
  // Tickets lists the day's plan alone; Today and the Part pages add the open sessions' tickets.
  const planned = useTicketsToday(date).tickets ?? [];
  const withOpen = useTicketsToday(date, { withOpen: true }).tickets ?? [];
  useTodayListStageSync(ticket, [...planned, ...withOpen], refreshTicketsToday);
  return (
    <>
      <HarnessTopBar
        title={props.code}
        subtitle={
          ticket === null
            ? undefined
            : [ticket.project?.name, ticket.title].filter(Boolean).join(" · ")
        }
        action={
          <TicketSessionButton
            key={props.code}
            code={props.code}
            coordinator={coordinators.coordinatorOf(props.code)}
            onDone={coordinators.refresh}
            tone="primary"
          />
        }
      />
      {ticket !== null ? (
        <TicketDetailView
          ticket={ticket}
          comments={
            comments._tag === "Success"
              ? [...comments.value.comments].toSorted((a, b) =>
                  a.createdAt.localeCompare(b.createdAt),
                )
              : null
          }
          commentsError={comments._tag === "Failure" ? causeMessage(comments.cause) : null}
          onPost={onPost}
          units={units.units}
          onAnswerParked={units.answerParked}
        />
      ) : (
        <HarnessContentCard>
          {detail._tag === "Failure" ? (
            <p className="text-harness-nav text-destructive" role="alert">
              {causeMessage(detail.cause)}
            </p>
          ) : (
            <T>
              <p className="text-harness-nav text-label-secondary">Loading the ticket…</p>
            </T>
          )}
        </HarnessContentCard>
      )}
    </>
  );
}
