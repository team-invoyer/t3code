import {
  groupBySeverity,
  isoDateToLocal,
  isVerifiedLive,
  shiftIsoDate,
  ticketDayState,
  ticketTotals,
} from "@t3tools/client-runtime/harness/ticket-groups";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale } from "gt-react";

import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { StagePill } from "./StagePill";
import {
  TicketSessionButton,
  useSessionButtonColumn,
  useTicketCoordinators,
  type TicketCoordinators,
} from "./TicketSessionButton";

/** Paper's severity dots for the labels Invoyer uses today. */
const SEVERITY_DOT: Record<string, string> = {
  "sev 1": "bg-destructive",
  "sev 2": "bg-[#E8710A]",
  "sev 3": "bg-[#D4A20B]",
  "sev e": "bg-[#0F8A86]",
};

function severityDotClass(label: string | null): string {
  return (label && SEVERITY_DOT[label.toLowerCase()]) || "bg-label-tertiary";
}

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
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={gt`Today's tickets`} />
        <HarnessContentCard className="gap-3.5">
          <div className="flex items-center gap-2.5 border-b border-border pb-3.5">
            <DateSwitcher {...props} day={day} locked={offline} />
            {count > 0 ? (
              <Totals tickets={props.tickets ?? []} dimmed={offline} />
            ) : (
              <div className="grow" />
            )}
            {offline ? null : (
              <button
                type="button"
                className="shrink-0 cursor-pointer text-xs font-medium text-accent-text outline-none focus-visible:underline"
                onClick={props.onRefresh}
              >
                <T>Refresh</T>
              </button>
            )}
          </div>
          {props.failure ? (
            <OfflineBanner
              failure={props.failure}
              clock={props.tickets ? syncedClock : null}
              onRetry={props.onRefresh}
            />
          ) : null}
          {props.tickets !== null && count === 0 && !offline ? (
            <p className="m-auto text-xs text-label-secondary" data-harness-empty-day="">
              <T>Nothing planned</T>
            </p>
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
  const gt = useGT();
  const { done, failed, open } = ticketTotals(tickets);
  const totals = [
    { n: open, tone: "text-accent-text", label: gt`open` },
    { n: done, tone: "text-success", label: gt`done` },
    { n: failed, tone: "text-destructive", label: gt`failed` },
  ].filter(({ n }) => n > 0);
  return (
    <div
      className={cn(
        "flex grow items-baseline gap-3.5 ps-1.5 text-xs text-label-secondary",
        dimmed && "opacity-50",
      )}
      data-harness-totals=""
    >
      {totals.map(({ n, tone, label }) => (
        <span key={label}>
          <span className={cn("text-harness-nav font-semibold", tone)}>{n}</span> {label}
        </span>
      ))}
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
          {clock ? gt`The list is from ${{ time: clock }}.` : failure.message}
        </p>
      </div>
      <Button size="xs" variant="outline" onClick={onRetry}>
        <T>Retry now</T>
      </Button>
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
  const column = useSessionButtonColumn();
  const dayLabel = useTicketDayLabel();
  const hasLabels = tickets.some((ticket) => dayLabel(ticket) !== null);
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
        <span className={cn(head, "w-19 shrink-0 max-xl:hidden", !hasLabels && "hidden")}>
          <T>Today</T>
        </span>
        <span className={cn(head, "w-24 shrink-0 text-right", column)}>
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
            <span className="font-mono text-2xs text-label-tertiary">{group.tickets.length}</span>
          </div>
          {group.tickets.map((ticket) => (
            <TicketRow
              key={ticket.code}
              ticket={ticket}
              hasLabels={hasLabels}
              coordinators={coordinators}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

/** How the ticket stands on the day; null while it is only planned, which every row here is. */
function useTicketDayLabel(): (ticket: TicketSummary) => string | null {
  const gt = useGT();
  return (ticket) => {
    switch (ticketDayState(ticket)) {
      case "done":
        return gt`Done`;
      case "failed":
        return gt`Failed`;
      case "open":
        return ticket.dailyStatusLabel?.trim().toLowerCase() === "planned"
          ? null
          : ticket.dailyStatusLabel || null;
    }
  };
}

function TicketRow({
  ticket,
  hasLabels,
  coordinators,
}: {
  /** Some ticket of the day has more to say than that it is planned. */
  readonly hasLabels: boolean;
  readonly ticket: TicketSummary;
  readonly coordinators: TicketCoordinators;
}) {
  const column = useSessionButtonColumn();
  const dayLabel = useTicketDayLabel();
  const state = ticketDayState(ticket);
  const label = dayLabel(ticket);
  return (
    <div
      className={cn(
        "flex h-9 shrink-0 items-center gap-3 border-b border-border pe-4 last:border-b-0 hover:bg-secondary max-xl:h-12",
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
        <span className="w-24 shrink-0 font-mono text-xs font-medium text-accent-text">
          {ticket.code}
        </span>
        <span className="flex min-w-0 grow items-baseline gap-x-2 overflow-clip max-xl:flex-col">
          <span className="max-w-full min-w-0 truncate text-harness-nav text-label-primary">
            {ticket.title}
          </span>
          {ticket.project ? (
            <span className="max-w-full min-w-0 flex-1 truncate text-xs text-label-tertiary">
              {ticket.project.name}
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 gap-x-3 gap-y-0.5 max-xl:w-30 max-xl:flex-col">
          <span className="flex w-30 shrink-0">
            <StagePill ticket={ticket} />
          </span>
          <span
            className={cn(
              "flex w-19 shrink-0",
              label === null && "max-xl:hidden",
              !hasLabels && "hidden",
            )}
          >
            {label === null ? null : (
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
                {label}
              </span>
            )}
          </span>
        </span>
      </Link>
      <span className={cn("flex w-24 shrink-0 justify-end", column)}>
        <TicketSessionButton
          code={ticket.code}
          coordinator={coordinators.coordinatorOf(ticket.code)}
          onDone={coordinators.refresh}
          finished={isVerifiedLive(ticket)}
        />
      </span>
    </div>
  );
}
