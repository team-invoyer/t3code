import {
  groupByPart,
  isVerifiedLive,
  localIsoDate,
  type TicketPart,
} from "@t3tools/client-runtime/harness/ticket-groups";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { useTicketSteps } from "../steps/nextSteps";
import { TicketStep } from "../steps/TicketStep";
import { StagePill } from "../tickets/StagePill";
import { useNowMs, useTicketsToday } from "../tickets/TicketsPage";
import {
  TicketSessionButton,
  useSessionButtonColumn,
  useTicketCoordinators,
} from "../tickets/TicketSessionButton";
import type { TicketsFailure } from "../tickets/TicketsView";
import { ConfirmationHint, ProjectHint, UnplannedHint } from "../today/ConfirmationHint";
import { PART_DOT, usePartTitle } from "../today/TodayView";

export interface PartsViewProps {
  readonly part: TicketPart;
  /** Null while the first answer is on its way. */
  readonly tickets: ReadonlyArray<TicketSummary> | null;
  readonly failure: TicketsFailure | null;
  /** What comes next in each ticket's chat, by ticket code. */
  readonly steps: ReadonlyMap<string, HarnessChatStep>;
}

/** Open tickets in one Part, planned today or with an open session, with their coordinator. */
export function PartsView(props: PartsViewProps) {
  const gt = useGT();
  const title = usePartTitle(props.part);
  const coordinators = useTicketCoordinators();
  const column = useSessionButtonColumn();
  const tickets =
    groupByPart(props.tickets ?? []).find((group) => group.part === props.part)?.tickets ?? [];
  const head = "text-2xs leading-3.5 font-medium text-label-secondary";
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={title} />
        <HarnessContentCard className="gap-3.5" data-harness-parts={props.part}>
          {props.failure ? (
            <p role="alert" className="text-xs text-destructive">
              {props.failure.unreachable ? gt`Invoyer unreachable` : props.failure.message}
            </p>
          ) : null}
          {props.tickets === null ? (
            <p className="text-harness-nav text-label-secondary">
              <T>Loading…</T>
            </p>
          ) : tickets.length === 0 ? (
            <p className="text-harness-nav text-label-secondary" data-harness-parts-empty="">
              <T>No tickets</T>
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
                <span className={cn(head, "w-36 shrink-0 xl:w-30")}>
                  <T>Stage</T>
                </span>
                <span className={cn(head, "w-44 shrink-0 max-xl:hidden")}>
                  <T>Session</T>
                </span>
                <span className={cn("w-24 shrink-0", column)} />
              </div>
              {tickets.map((ticket) => {
                const coordinator = coordinators.coordinatorOf(ticket.code);
                return (
                  <div
                    key={ticket.code}
                    className={cn(
                      "flex h-9 shrink-0 items-center gap-3 border-b border-border pe-4 last:border-b-0 hover:bg-secondary max-xl:h-12",
                      isVerifiedLive(ticket) && "opacity-50",
                    )}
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
                      <span className="flex min-w-0 grow items-baseline gap-x-2 overflow-hidden max-xl:flex-col">
                        <span className="min-w-0 max-w-full truncate text-harness-nav text-label-primary">
                          {ticket.title}
                        </span>
                        <span className="flex w-full min-w-0 items-baseline gap-2 xl:contents">
                          <ConfirmationHint ticket={ticket} />
                          <UnplannedHint ticket={ticket} />
                          <ProjectHint ticket={ticket} />
                        </span>
                      </span>
                      <span className="flex shrink-0 gap-x-3 gap-y-0.5 max-xl:w-36 max-xl:flex-col">
                        <span className="flex w-30 shrink-0">
                          <StagePill ticket={ticket} />
                        </span>
                        <TicketStep
                          chat={props.steps.get(ticket.code) ?? null}
                          className="w-36 xl:w-44"
                        />
                      </span>
                    </Link>
                    <span className={cn("flex w-24 shrink-0 justify-end", column)}>
                      <TicketSessionButton
                        code={ticket.code}
                        coordinator={coordinator}
                        onDone={coordinators.refresh}
                        finished={isVerifiedLive(ticket)}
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

export function PartsPage({ part }: { readonly part: TicketPart }) {
  const { tickets, failure } = useTicketsToday(localIsoDate(useNowMs()), { withOpen: true });
  return <PartsView part={part} tickets={tickets} failure={failure} steps={useTicketSteps()} />;
}
