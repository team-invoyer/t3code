import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { askingUnits } from "@t3tools/client-runtime/harness/status-list";
import { isVerifiedLive, localIsoDate } from "@t3tools/client-runtime/harness/ticket-groups";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TicketDetail, TicketSummary } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { useQuietThreadShells } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";

import { invoyerReadersAtom } from "../computers";
import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { useChatSteps } from "../steps/nextSteps";
import {
  TicketSessionButton,
  useTicketCoordinators,
  useTicketHome,
} from "../tickets/TicketSessionButton";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { refreshTicketsToday } from "../tickets/ticketsQuery";
import { useRecordVisit } from "../useRecordVisit";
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

const NO_UNITS = { coordinatorThreadId: null, units: [] };

/** Which computers the page of a ticket works with. */
interface TicketPlace {
  /** The one with the ticket's chat: its units, and every write goes there. */
  readonly home: EnvironmentId;
  /** The ticket and its comments come from here first, then from `alsoFrom`. */
  readonly from: EnvironmentId;
  readonly alsoFrom: EnvironmentId;
  /** Why nothing may be written now, empty for the moment of finding out; null while it may. */
  readonly writesOff: string | null;
}

/** Null while the app knows no computer. */
function useTicketPlace(code: string): TicketPlace | null {
  const gt = useGT();
  const found = useTicketHome(code);
  const [reader] = useAtomValue(invoyerReadersAtom);
  if (reader === undefined) return null;
  if (found?.kind !== "on") {
    return {
      home: reader,
      from: reader,
      alsoFrom: reader,
      writesOff: found === null ? "" : null,
    };
  }
  const { environmentId: home, name, connected } = found.computer;
  return connected
    ? { home, from: home, alsoFrom: reader, writesOff: null }
    : {
        home,
        // Invoyer tells every computer the same, so one that is there is newer than what is kept.
        from: reader,
        alsoFrom: home,
        writesOff: gt`Last seen on ${{ computer: name }}, which is not connected.`,
      };
}

/** What the first computer told, else the other one: a page never goes blank between the two. */
const toldBy = <A, E>(first: AsyncResult.AsyncResult<A, E>, other: AsyncResult.AsyncResult<A, E>) =>
  first._tag === "Success" || other._tag !== "Success" ? first : other;

export function TicketDetailPage({ code }: { readonly code: string }) {
  const place = useTicketPlace(code);
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        {place === null ? (
          <>
            <HarnessTopBar title={code} />
            <HarnessContentCard>
              <T>
                <p className="text-harness-nav text-label-secondary">Connecting…</p>
              </T>
            </HarnessContentCard>
          </>
        ) : (
          <TicketDetailLoaded code={code} place={place} />
        )}
      </div>
    </SidebarInset>
  );
}

function TicketDetailLoaded(props: { readonly code: string; readonly place: TicketPlace }) {
  const { home, from, alsoFrom, writesOff } = props.place;
  const input = { code: props.code };
  const commentsAtom = ticketCommentsQuery({ environmentId: from, input });
  const detail = toldBy(
    useAtomValue(ticketDetailQuery({ environmentId: from, input })),
    useAtomValue(ticketDetailQuery({ environmentId: alsoFrom, input })),
  );
  const comments = toldBy(
    useAtomValue(commentsAtom),
    useAtomValue(ticketCommentsQuery({ environmentId: alsoFrom, input })),
  );
  const refreshComments = useAtomRefresh(commentsAtom);
  const postComment = useAtomCommand(ticketPostComment, { reportFailure: false });
  const unitsAtom = ticketUnitsQuery({
    environmentId: home,
    input: { ticket: props.code },
  });
  const unitsResult = useAtomValue(unitsAtom);
  const refreshUnits = useAtomRefresh(unitsAtom);
  const answer = useAtomCommand(ticketAnswerParked, { reportFailure: false });
  const recordVisit = useRecordVisit();
  const shells = useQuietThreadShells();
  const steps = useChatSteps();
  const units: TicketUnitsSource = {
    units: unitsResult._tag === "Success" ? unitsResult.value : null,
    answerParked:
      unitsResult._tag === "Success"
        ? async (answers) => {
            const result = await answer({
              environmentId: home,
              input: { ticket: props.code, answers },
            });
            if (result._tag !== "Success")
              return { ok: false, message: causeMessage(result.cause) };
            recordVisit(scopeThreadRef(home, result.value.coordinatorThreadId as ThreadId));
            refreshUnits();
            return { ok: true };
          }
        : null,
  };

  const onPost = async (text: string): Promise<PostOutcome> => {
    const result = await postComment({
      environmentId: home,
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
        action={
          <TicketSessionButton
            key={props.code}
            code={props.code}
            coordinator={coordinators.coordinatorOf(props.code)}
            onDone={coordinators.refresh}
            tone="primary"
            finished={ticket !== null && isVerifiedLive(ticket)}
          />
        }
      />
      {writesOff ? (
        <p
          role="status"
          className="rounded-xl bg-warning-subtle px-4 py-2 text-xs text-warning"
          data-harness-ticket-away=""
        >
          {writesOff}
        </p>
      ) : null}
      {ticket !== null ? (
        <TicketDetailView
          environmentId={home}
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
          asking={askingUnits(units.units ?? NO_UNITS, home, { shells, steps })}
          onAnswerParked={units.answerParked}
          writesOff={writesOff}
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
