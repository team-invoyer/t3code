import type { TicketSummary } from "@t3tools/contracts/tickets";
import { Link } from "@tanstack/react-router";
import { Plural, T, useGT, useLocale, Var } from "gt-react";

import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { StagePill } from "./StagePill";
import {
  TicketSessionButton,
  useTicketCoordinators,
  type TicketCoordinators,
} from "./TicketSessionButton";
import {
  groupBySeverity,
  isoDateToLocal,
  severityDotClass,
  shiftIsoDate,
  ticketDayState,
  ticketTotals,
} from "./ticketGroups";

export interface TicketsFailure {
  /** Invoyer (or the server) could not be reached, as opposed to a refused request. */
  readonly unreachable: boolean;
  readonly message: string;
}

export interface TicketsViewProps {
  /** The shown day, `YYYY-MM-DD`. */
  readonly date: string;
  readonly today: string;
  /** Null while the first answer is on its way; kept from the last success while offline. */
  readonly tickets: ReadonlyArray<TicketSummary> | null;
  readonly failure: TicketsFailure | null;
  /** When the shown list was synced, in ms; null when it never was. */
  readonly syncedAt: number | null;
  readonly onDateChange: (date: string) => void;
  readonly onRefresh: () => void;
}

function useDayLabel(date: string) {
  const locale = useLocale();
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(isoDateToLocal(date));
}

function useClockLabel(ms: number | null) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return ms === null ? null : formatShortTimestamp(new Date(ms).toISOString(), timestampFormat);
}

export function TicketsView(props: TicketsViewProps) {
  const gt = useGT();
  const day = useDayLabel(props.date);
  const syncedClock = useClockLabel(props.syncedAt);
  const offline = props.failure !== null;
  const count = props.tickets?.length ?? 0;
  const subtitle = offline
    ? syncedClock && props.tickets
      ? gt`${{ day }} · offline, showing list from ${{ time: syncedClock }}`
      : gt`${{ day }} · offline`
    : props.tickets === null
      ? day
      : count === 0
        ? gt`${{ day }} · nothing planned in invoyer.cloud`
        : gt`${{ day }} · ${{ count }} planned in invoyer.cloud`;
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={gt`Today's tickets`} subtitle={subtitle} />
        <HarnessContentCard className="gap-3.5">
          <div className="flex items-center gap-2.5 border-b border-border pb-3.5">
            <DateSwitcher {...props} day={day} locked={offline} />
            {count > 0 ? (
              <Totals tickets={props.tickets ?? []} dimmed={offline} />
            ) : (
              <div className="grow" />
            )}
            <SyncStatus
              syncedAt={props.syncedAt}
              clock={syncedClock}
              offline={offline}
              onRefresh={props.onRefresh}
            />
          </div>
          {props.failure ? (
            <OfflineBanner
              failure={props.failure}
              clock={props.tickets ? syncedClock : null}
              onRetry={props.onRefresh}
            />
          ) : null}
          {props.tickets !== null && count === 0 && !offline ? (
            <EmptyDay day={day} isToday={props.date === props.today} />
          ) : null}
          {count > 0 ? <TicketTable tickets={props.tickets ?? []} dimmed={offline} /> : null}
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}

function ChevronIcon({ direction }: { readonly direction: "left" | "right" }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 12"
      className="size-3 text-label-secondary"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={direction === "left" ? "M7.5 3L4.5 6L7.5 9" : "M4.5 3L7.5 6L4.5 9"} />
    </svg>
  );
}

function DateSwitcher({
  date,
  today,
  day,
  locked,
  onDateChange,
}: TicketsViewProps & { readonly day: string; readonly locked: boolean }) {
  const gt = useGT();
  const stepClass =
    "flex h-7 w-7.5 shrink-0 cursor-pointer items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default";
  return (
    <>
      <div
        className={cn(
          "flex h-7.5 items-center rounded-lg border border-input",
          locked && "opacity-40",
        )}
        data-harness-date-switcher=""
      >
        <button
          type="button"
          className={cn(stepClass, "border-e border-border")}
          aria-label={gt`Previous day`}
          disabled={locked}
          onClick={() => onDateChange(shiftIsoDate(date, -1))}
        >
          <ChevronIcon direction="left" />
        </button>
        <span className="px-3.5 text-harness-nav font-semibold text-label-primary">{day}</span>
        <button
          type="button"
          className={cn(stepClass, "border-s border-border")}
          aria-label={gt`Next day`}
          disabled={locked}
          onClick={() => onDateChange(shiftIsoDate(date, 1))}
        >
          <ChevronIcon direction="right" />
        </button>
      </div>
      <button
        type="button"
        className={cn(
          "flex h-7.5 cursor-pointer items-center rounded-lg bg-secondary px-3 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default",
          date === today ? "text-label-tertiary" : "text-label-primary",
          locked && "opacity-40",
        )}
        disabled={locked || date === today}
        onClick={() => onDateChange(today)}
      >
        <T>Today</T>
      </button>
    </>
  );
}

function Totals({
  tickets,
  dimmed,
}: {
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly dimmed: boolean;
}) {
  const totals = ticketTotals(tickets);
  const number = "text-harness-nav font-semibold";
  return (
    <div
      className={cn(
        "flex grow items-baseline gap-3.5 ps-1.5 text-xs text-label-secondary",
        dimmed && "opacity-50",
      )}
      data-harness-totals=""
    >
      <T>
        <span>
          <span className={cn(number, "text-label-primary")}>
            <Var>{totals.scheduled}</Var>
          </span>{" "}
          scheduled
        </span>
      </T>
      <T>
        <span>
          <span className={cn(number, "text-accent-text")}>
            <Var>{totals.open}</Var>
          </span>{" "}
          open
        </span>
      </T>
      <T>
        <span>
          <span className={cn(number, "text-success")}>
            <Var>{totals.done}</Var>
          </span>{" "}
          done
        </span>
      </T>
      <T>
        <span>
          <span className={cn(number, "text-destructive")}>
            <Var>{totals.failed}</Var>
          </span>{" "}
          failed
        </span>
      </T>
    </div>
  );
}

function SyncStatus({
  syncedAt,
  clock,
  offline,
  onRefresh,
}: {
  readonly syncedAt: number | null;
  readonly clock: string | null;
  readonly offline: boolean;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const relative = useRelativeTimeState(
    syncedAt === null ? null : new Date(syncedAt).toISOString(),
  );
  if (offline) {
    return (
      <div className="flex shrink-0 items-center gap-1.5 text-xs text-label-secondary">
        <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
        {clock ? gt`Offline · last synced ${{ time: clock }}` : gt`Offline`}
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-1.5 text-xs text-label-secondary">
      {relative.status === "relative" ? (
        <>
          <span className="size-1.5 shrink-0 rounded-full bg-success" />
          <span>{gt`synced ${{ when: relative.label }} ·`}</span>
        </>
      ) : null}
      <button
        type="button"
        className="cursor-pointer font-medium text-accent-text outline-none focus-visible:underline"
        onClick={onRefresh}
      >
        <T>Refresh</T>
      </button>
    </div>
  );
}

function OfflineBanner({
  failure,
  clock,
  onRetry,
}: {
  readonly failure: TicketsFailure;
  readonly clock: string | null;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  return (
    <div
      role="alert"
      className="flex items-center gap-3 rounded-harness-card bg-destructive-subtle px-4 py-2.5 text-xs"
      data-harness-offline-banner=""
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 18 18"
        className="size-4.5 shrink-0 text-destructive"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <path d="M2 6.5a10 10 0 0 1 14 0M4.5 9.3a6.5 6.5 0 0 1 9 0M7 12a3 3 0 0 1 4 0M3 3l12 12" />
      </svg>
      <div className="flex grow flex-col gap-0.5">
        <p className="text-harness-nav font-semibold text-destructive">
          {failure.unreachable ? gt`Invoyer unreachable` : gt`Invoyer refused the request`}
        </p>
        <p className="text-label-secondary">
          {clock
            ? gt`Showing the plan as synced at ${{ time: clock }}. Changes made in invoyer.cloud since then are not here. Retrying every minute.`
            : failure.message}
        </p>
      </div>
      <Button size="xs" variant="outline" onClick={onRetry}>
        <T>Retry now</T>
      </Button>
    </div>
  );
}

function EmptyDay({ day, isToday }: { readonly day: string; readonly isToday: boolean }) {
  const gt = useGT();
  return (
    <div className="flex flex-col items-center gap-3.5 pt-30 pb-40" data-harness-empty-day="">
      <div className="flex size-12 items-center justify-center rounded-xl bg-muted">
        <svg
          aria-hidden="true"
          viewBox="0 0 22 22"
          className="size-5.5 text-label-tertiary"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <rect x="3" y="4.5" width="16" height="14" rx="2.5" />
          <path d="M3 9h16M7.5 2.5v4M14.5 2.5v4" />
        </svg>
      </div>
      <div className="flex flex-col items-center gap-1.5">
        <p className="text-lg leading-5.5 font-semibold tracking-tight text-label-primary">
          {isToday ? <T>Nothing planned for today</T> : <T>Nothing planned for this day</T>}
        </p>
        <p className="w-95 text-center text-harness-nav leading-4.75 text-label-secondary">
          {gt`invoyer.cloud has no tickets on ${{ day }}. Plan the day there, or pick up work that is already running.`}
        </p>
      </div>
      <div className="flex items-center gap-5 pt-1 text-harness-nav font-medium text-accent-text">
        <Link to="/night-queue">
          <T>Night queue →</T>
        </Link>
        <span className="h-3.5 w-px shrink-0 bg-border" />
        <Link to="/projects">
          <T>Projects →</T>
        </Link>
      </div>
    </div>
  );
}

function TicketTable({
  tickets,
  dimmed,
}: {
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly dimmed: boolean;
}) {
  const head = "text-2xs leading-3.5 font-medium text-label-secondary";
  const coordinators = useTicketCoordinators();
  return (
    <div
      className={cn(
        "flex min-h-0 flex-col overflow-clip rounded-harness-card border border-border",
        dimmed && "opacity-50",
      )}
      data-harness-ticket-table=""
    >
      <div className="flex h-7.5 shrink-0 items-center gap-3 border-b border-border px-4">
        <span className={cn(head, "w-24 shrink-0")}>
          <T>Ticket</T>
        </span>
        <span className={cn(head, "grow")}>
          <T>Title</T>
        </span>
        <span className={cn(head, "w-30 shrink-0")}>
          <T>Stage</T>
        </span>
        <span className={cn(head, "w-19 shrink-0")}>
          <T>Today</T>
        </span>
        <span className={cn(head, "w-24 shrink-0 text-right")}>
          <T>Session</T>
        </span>
      </div>
      {groupBySeverity(tickets).map((group) => (
        <section key={group.label ?? ""} data-harness-severity={group.label ?? ""}>
          <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border bg-muted px-4 text-xs">
            <span className={cn("size-2 shrink-0 rounded-full", severityDotClass(group.label))} />
            <span className="grow font-semibold text-label-primary">
              {group.label ?? <T>No severity</T>}
            </span>
            <span className="font-mono text-2xs text-label-tertiary">
              <T>
                <Plural
                  n={group.tickets.length}
                  one={
                    <>
                      <Var>{group.tickets.length}</Var> ticket
                    </>
                  }
                >
                  <Var>{group.tickets.length}</Var> tickets
                </Plural>
              </T>
            </span>
          </div>
          {group.tickets.map((ticket) => (
            <TicketRow key={ticket.code} ticket={ticket} coordinators={coordinators} />
          ))}
        </section>
      ))}
    </div>
  );
}

function TicketRow({
  ticket,
  coordinators,
}: {
  readonly ticket: TicketSummary;
  readonly coordinators: TicketCoordinators;
}) {
  const gt = useGT();
  const state = ticketDayState(ticket);
  return (
    <div
      className={cn(
        "flex h-9 shrink-0 items-center gap-3 border-b border-border pe-4 last:border-b-0 hover:bg-secondary",
        state !== "open" && "opacity-50",
      )}
      data-harness-ticket={ticket.code}
      data-state={state}
    >
      <Link
        to="/tickets/$code"
        params={{ code: ticket.code }}
        className="flex h-full min-w-0 grow items-center gap-3 ps-4"
      >
        <span className="flex w-24 shrink-0 items-center gap-1.5">
          <span className="font-mono text-xs font-medium text-accent-text">{ticket.code}</span>
          {state === "done" ? (
            <svg
              role="img"
              aria-label={gt`Done`}
              viewBox="0 0 12 12"
              className="size-3 shrink-0 text-success"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2.5 6.2L5 8.5L9.5 3.5" />
            </svg>
          ) : state === "failed" ? (
            <svg
              role="img"
              aria-label={gt`Failed`}
              viewBox="0 0 12 12"
              className="size-3 shrink-0 text-destructive"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            >
              <path d="M3.2 3.2L8.8 8.8M8.8 3.2L3.2 8.8" />
            </svg>
          ) : null}
        </span>
        <span className="flex min-w-0 grow items-baseline gap-2 overflow-clip">
          <span className="shrink-0 text-harness-nav whitespace-pre text-label-primary">
            {ticket.title}
          </span>
          {ticket.project ? (
            <span className="min-w-0 shrink truncate text-xs text-label-tertiary">
              {ticket.project.name}
            </span>
          ) : null}
        </span>
        <span className="flex w-30 shrink-0">
          <StagePill ticket={ticket} />
        </span>
        <span className="flex w-19 shrink-0">
          {ticket.dailyStatusLabel ? (
            <span
              className={cn(
                "rounded-full px-1.75 py-px text-2xs leading-3.5 font-medium whitespace-nowrap",
                state === "done"
                  ? "bg-success-subtle text-success"
                  : state === "failed"
                    ? "bg-destructive-subtle text-destructive"
                    : "border border-border text-label-secondary",
              )}
            >
              {ticket.dailyStatusLabel}
            </span>
          ) : null}
        </span>
      </Link>
      <span className="flex w-24 shrink-0 justify-end">
        <TicketSessionButton
          code={ticket.code}
          coordinator={coordinators.coordinatorOf(ticket.code)}
          onDone={coordinators.refresh}
        />
      </span>
    </div>
  );
}
