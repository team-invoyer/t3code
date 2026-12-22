import type { HarnessTicketCoordinator } from "@t3tools/contracts/harnessTools";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { StagePill } from "../tickets/StagePill";
import { localIsoDate } from "../tickets/ticketGroups";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import { TicketSessionButton, useTicketCoordinators } from "../tickets/TicketSessionButton";
import type { TicketsFailure } from "../tickets/TicketsView";
import { ConfirmationHint, UnplannedHint } from "../today/ConfirmationHint";
import { groupByPart, type TicketPart } from "../today/todayModel";
import { PART_DOT, usePartCopy } from "../today/TodayView";

export interface PartsViewProps {
  readonly part: TicketPart;
  /** Null while the first answer is on its way. */
  readonly tickets: ReadonlyArray<TicketSummary> | null;
  readonly failure: TicketsFailure | null;
}

/** Open tickets in one Part, planned today or with an open session, with their coordinator. */
export function PartsView(props: PartsViewProps) {
  const gt = useGT();
  const copy = usePartCopy(props.part);
  const coordinators = useTicketCoordinators();
  const tickets =
    groupByPart(props.tickets ?? []).find((group) => group.part === props.part)?.tickets ?? [];
  const head = "text-2xs leading-3.5 font-medium text-label-secondary";
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={copy.title} subtitle={copy.note} />
        <HarnessContentCard className="gap-3.5" data-harness-parts={props.part}>
          {props.failure ? (
            <p role="alert" className="text-xs text-destructive">
              {props.failure.unreachable ? gt`Invoyer unreachable` : props.failure.message}
            </p>
          ) : null}
          {props.tickets === null ? (
            <p className="text-harness-nav text-label-secondary">
              <T>Loading today's tickets…</T>
            </p>
          ) : tickets.length === 0 ? (
            <p className="text-harness-nav text-label-secondary" data-harness-parts-empty="">
              <T>No ticket planned today or with an open session is in this part.</T>
            </p>
          ) : (
            <div className="flex min-h-0 flex-col overflow-clip rounded-harness-card border border-border">
              <div className="flex h-7.5 shrink-0 items-center gap-3 border-b border-border px-4">
                <span className={cn("size-2 shrink-0 rounded-full", PART_DOT[props.part])} />
                <span className={cn(head, "w-24 shrink-0")}>
                  <T>Ticket</T>
                </span>
                <span className={cn(head, "grow")}>
                  <T>Title</T>
                </span>
                <span className={cn(head, "w-30 shrink-0")}>
                  <T>Stage</T>
                </span>
                <span className={cn(head, "w-28 shrink-0")}>
                  <T>Coordinator</T>
                </span>
                <span className="w-24 shrink-0" />
              </div>
              {tickets.map((ticket) => {
                const coordinator = coordinators.coordinatorOf(ticket.code);
                return (
                  <div
                    key={ticket.code}
                    className="flex h-9 shrink-0 items-center gap-3 border-b border-border pe-4 last:border-b-0 hover:bg-secondary"
                    data-harness-part-ticket={ticket.code}
                  >
                    <Link
                      to="/tickets/$code"
                      params={{ code: ticket.code }}
                      className="flex h-full min-w-0 grow items-center gap-3 ps-4"
                    >
                      <span className="size-2 shrink-0" />
                      <span className="w-24 shrink-0 font-mono text-xs font-medium text-accent-text">
                        {ticket.code}
                      </span>
                      <span className="flex min-w-0 grow items-baseline gap-2 overflow-hidden">
                        <span className="min-w-0 truncate text-harness-nav text-label-primary">
                          {ticket.title}
                        </span>
                        <ConfirmationHint ticket={ticket} />
                        <UnplannedHint ticket={ticket} />
                        {ticket.project ? (
                          <span className="min-w-0 flex-1 truncate text-xs text-label-tertiary">
                            {ticket.project.name}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex w-30 shrink-0">
                        <StagePill ticket={ticket} />
                      </span>
                    </Link>
                    <CoordinatorState coordinator={coordinator} />
                    <span className="flex w-24 shrink-0 justify-end">
                      <TicketSessionButton
                        code={ticket.code}
                        coordinator={coordinator}
                        onDone={coordinators.refresh}
                      />
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}

function CoordinatorState({
  coordinator,
}: {
  readonly coordinator: HarnessTicketCoordinator | null;
}) {
  const gt = useGT();
  const state = coordinator?.state ?? "none";
  const { label, dot } =
    state === "working"
      ? { label: gt`Working`, dot: "bg-primary" }
      : state === "waiting"
        ? { label: gt`Waiting on you`, dot: "bg-warning" }
        : state === "idle"
          ? { label: gt`Idle`, dot: "bg-label-tertiary" }
          : { label: gt`No session`, dot: null };
  return (
    <span
      className="flex w-28 shrink-0 items-center gap-1.5 text-xs text-label-secondary"
      data-harness-coordinator-state={state}
    >
      {dot ? <span className={cn("size-1.5 shrink-0 rounded-full", dot)} /> : null}
      {label}
    </span>
  );
}

export function PartsPage({ part }: { readonly part: TicketPart }) {
  const { tickets, failure } = useTicketsToday(localIsoDate(useNowMs()), { withOpen: true });
  return <PartsView part={part} tickets={tickets} failure={failure} />;
}
