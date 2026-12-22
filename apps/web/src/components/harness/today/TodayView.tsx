import type { TicketSummary } from "@t3tools/contracts/tickets";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { StagePill } from "../tickets/StagePill";
import {
  TicketSessionButton,
  useTicketCoordinators,
  type TicketCoordinators,
} from "../tickets/TicketSessionButton";
import type { TicketsFailure } from "../tickets/TicketsView";
import { ConfirmationHint, UnplannedHint } from "./ConfirmationHint";
import { groupByPart, type TicketPart, type TodaySession, type TodayWait } from "./todayModel";

export type TodayState = "waiting" | "clear" | "broke";

export interface TodayViewProps {
  /** The long date for the top bar, e.g. "Monday, December 14". */
  readonly dayLabel: string;
  readonly waits: ReadonlyArray<TodayWait>;
  readonly sessions: ReadonlyArray<TodaySession>;
  readonly tickets: ReadonlyArray<TicketSummary> | null;
  readonly ticketsFailure: TicketsFailure | null;
  readonly onRetryTickets: () => void;
}

function todayState(props: Pick<TodayViewProps, "waits" | "ticketsFailure">): TodayState {
  if (props.ticketsFailure !== null) return "broke";
  return props.waits.length === 0 ? "clear" : "waiting";
}

export function TodayView(props: TodayViewProps) {
  const gt = useGT();
  const state = todayState(props);
  const count = props.waits.length;
  const ticketsSection = <TicketsByPart tickets={props.tickets ?? []} />;
  const sessionsSection = <LiveSessions sessions={props.sessions} />;
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={gt`Today`} subtitle={props.dayLabel} />
        <HarnessContentCard data-harness-today-state={state}>
          {props.ticketsFailure ? (
            <div className="flex flex-col gap-2 pb-4">
              <InvoyerBanner failure={props.ticketsFailure} onRetry={props.onRetryTickets} />
            </div>
          ) : null}
          <h2 className="pb-3 text-lg leading-6 font-semibold text-label-primary">
            {count === 0
              ? gt`Nothing waits on you`
              : gt`${plural({ count }, { one: part`${{ count }} thing waits on you`, other: part`${{ count }} things wait on you` })}`}
          </h2>
          {count === 0 ? (
            <>
              <AllClear />
              {sessionsSection}
              {ticketsSection}
            </>
          ) : (
            <>
              <WaitsList waits={props.waits} />
              {ticketsSection}
              {sessionsSection}
            </>
          )}
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}

function InvoyerBanner({
  failure,
  onRetry,
}: {
  readonly failure: TicketsFailure;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  return (
    <div
      role="alert"
      className="flex items-center gap-2 rounded-harness-card border border-warning/55 bg-warning-subtle py-1.5 ps-3 pe-1.5 text-xs"
      data-harness-today-banner="invoyer"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 18 18"
        className="size-4 shrink-0 text-warning"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M9 2.8L16 15H2L9 2.8Z" />
        <path d="M9 7.5V10.5" />
        <circle cx="9" cy="12.8" r="0.8" fill="currentColor" stroke="none" />
      </svg>
      <div className="flex min-w-0 grow items-baseline gap-2">
        <p className="shrink-0 text-harness-nav font-semibold text-label-primary">
          {failure.unreachable ? gt`Invoyer can't be reached` : gt`Invoyer refused the request`}
        </p>
        <p className="min-w-0 truncate text-label-secondary">
          {failure.unreachable ? gt`showing last values · retrying every minute` : failure.message}
        </p>
      </div>
      <Button size="xs" variant="outline" onClick={onRetry}>
        <T>Retry now</T>
      </Button>
    </div>
  );
}

function AllClear() {
  return (
    <div className="flex h-7 shrink-0 items-center gap-2" data-harness-all-clear="">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-success-subtle">
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="size-3 text-success"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M5.5 10.2L8.6 13.2L14.5 7" />
        </svg>
      </span>
      <p className="text-harness-nav font-semibold text-label-primary">
        <T>All clear</T>
      </p>
    </div>
  );
}

function WaitIcon({ kind }: { readonly kind: TodayWait["kind"] }) {
  const path =
    kind === "approval" || kind === "settings" ? (
      <>
        <path d="M9 2L15 4.5V8.5C15 12 12.5 14.8 9 16C5.5 14.8 3 12 3 8.5V4.5L9 2Z" />
        <path d="M6.5 9L8.3 10.8L11.5 7.3" />
      </>
    ) : kind === "action" ? (
      <path d="M6 4.5V13.5L13.5 9L6 4.5Z" />
    ) : (
      <>
        <circle cx="9" cy="9" r="6.5" />
        <path d="M7.2 7.2C7.2 6.2 8 5.5 9 5.5C10 5.5 10.8 6.2 10.8 7.1C10.8 8.3 9 8.4 9 9.8" />
        <circle cx="9" cy="12.2" r="0.8" fill="currentColor" stroke="none" />
      </>
    );
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-subtle">
      <svg
        aria-hidden="true"
        viewBox="0 0 18 18"
        className="size-3.5 text-primary"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {path}
      </svg>
    </span>
  );
}

function useWaitKindLabel(kind: TodayWait["kind"]) {
  const gt = useGT();
  switch (kind) {
    case "approval":
      return gt`Approval needed`;
    case "input":
      return gt`Question waiting`;
    case "action":
      return gt`Action needed`;
    case "request":
      return gt`Guest message waiting`;
    case "settings":
      return gt`Approve the folder's hooks and permissions`;
  }
}

function WaitsList({ waits }: { readonly waits: ReadonlyArray<TodayWait> }) {
  return (
    <div
      className="flex flex-col rounded-harness-card border border-border px-3"
      data-harness-waits=""
    >
      {waits.map((wait) => (
        <WaitRow key={`${wait.environmentId}:${wait.threadId}:${wait.kind}`} wait={wait} />
      ))}
    </div>
  );
}

function WaitRow({ wait }: { readonly wait: TodayWait }) {
  const gt = useGT();
  const kindLabel = useWaitKindLabel(wait.kind);
  return (
    <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border last:border-b-0">
      <WaitIcon kind={wait.kind} />
      <div className="flex min-w-0 grow items-baseline gap-2">
        <p className="min-w-0 shrink-0 truncate text-harness-nav font-semibold text-label-primary">
          {wait.title}
        </p>
        <p className="min-w-0 truncate text-xs text-label-secondary">
          {wait.branch ? gt`${{ kind: kindLabel }} · ${{ branch: wait.branch }}` : kindLabel}
        </p>
      </div>
      <p className="w-20 shrink-0 text-right text-xs text-label-secondary">
        <RelativeTime timestamp={wait.since} />
      </p>
      <div className="flex w-32.5 shrink-0 justify-end">
        <Button
          size="xs"
          variant="outline"
          render={
            wait.kind === "settings" ? (
              <Link to="/waiting" />
            ) : (
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId: wait.environmentId, threadId: wait.threadId }}
              />
            )
          }
        >
          <T>Open</T>
        </Button>
      </div>
    </div>
  );
}

function SectionHeader({ title, note }: { readonly title: ReactNode; readonly note?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <p className="text-harness-nav font-semibold text-label-primary">{title}</p>
      {note ? <p className="grow text-xs text-label-secondary">{note}</p> : null}
    </div>
  );
}

export const PART_DOT: Record<TicketPart, string> = {
  brainstorm: "bg-info",
  coding: "bg-primary",
  testing: "bg-success",
  blocked: "bg-destructive",
};

export function usePartCopy(ticketPart: TicketPart) {
  const gt = useGT();
  switch (ticketPart) {
    case "brainstorm":
      return { title: gt`1 · Brainstorm`, note: gt`you present` };
    case "coding":
      return { title: gt`2 · Coding`, note: gt`runs without you` };
    case "testing":
      return { title: gt`3 · Testing & shipping`, note: gt`you present` };
    case "blocked":
      return { title: gt`Blocked`, note: gt`waits on you` };
  }
}

function TicketsByPart({ tickets }: { readonly tickets: ReadonlyArray<TicketSummary> }) {
  const gt = useGT();
  const coordinators = useTicketCoordinators();
  const groups = groupByPart(tickets);
  if (groups.length === 0) return null;
  return (
    <section className="flex flex-col gap-2 pt-4" data-harness-tickets-by-part="">
      <SectionHeader title={gt`Tickets by part`} note={gt`synced from Invoyer`} />
      <div className="flex flex-col overflow-clip rounded-harness-card border border-border">
        {groups.map((group) => (
          <PartGroupRows
            key={group.part}
            ticketPart={group.part}
            tickets={group.tickets}
            coordinators={coordinators}
          />
        ))}
      </div>
    </section>
  );
}

function PartGroupRows({
  ticketPart,
  tickets,
  coordinators,
}: {
  readonly ticketPart: TicketPart;
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly coordinators: TicketCoordinators;
}) {
  const gt = useGT();
  const copy = usePartCopy(ticketPart);
  const count = tickets.length;
  return (
    <div data-harness-part={ticketPart}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border bg-muted px-3 text-xs">
        <span className={cn("size-2 shrink-0 rounded-full", PART_DOT[ticketPart])} />
        <span className="font-semibold text-label-primary">{copy.title}</span>
        <span className="grow text-label-secondary">{copy.note}</span>
        <span className="font-mono text-2xs text-label-tertiary">
          {gt`${plural({ count }, { one: part`${{ count }} ticket`, other: part`${{ count }} tickets` })}`}
        </span>
      </div>
      {tickets.map((ticket) => (
        <div
          key={ticket.code}
          className="flex h-9 shrink-0 items-center gap-3 border-b border-border pe-3 hover:bg-secondary"
        >
          <Link
            to="/tickets/$code"
            params={{ code: ticket.code }}
            className="flex h-full min-w-0 grow items-center gap-3 ps-3"
          >
            <span className="w-24 shrink-0 font-mono text-xs font-medium text-accent-text">
              {ticket.code}
            </span>
            <span className="flex min-w-0 grow items-baseline gap-2 overflow-hidden">
              <span className="min-w-0 truncate text-harness-nav font-medium text-label-primary">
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
            <span className="flex w-32.5 shrink-0 justify-end">
              <StagePill ticket={ticket} className="rounded-md px-1.5 py-0" />
            </span>
          </Link>
          <span className="flex w-20 shrink-0 justify-end">
            <TicketSessionButton
              code={ticket.code}
              coordinator={coordinators.coordinatorOf(ticket.code)}
              onDone={coordinators.refresh}
            />
          </span>
        </div>
      ))}
    </div>
  );
}

function LiveSessions({ sessions }: { readonly sessions: ReadonlyArray<TodaySession> }) {
  const gt = useGT();
  const head = "text-2xs leading-3.5 font-medium text-label-secondary";
  return (
    <section className="flex flex-col gap-2 pt-4" data-harness-live-sessions="">
      <SectionHeader title={gt`Live sessions`} />
      <div className="flex flex-col rounded-harness-card border border-border px-3">
        <div className="flex h-7 shrink-0 items-center gap-3 border-b border-border last:border-b-0">
          <span className="w-3.5 shrink-0" />
          <span className={cn(head, "grow")}>
            <T>Session</T>
          </span>
          <span className={cn(head, "w-57.5 shrink-0")}>
            <T>Branch</T>
          </span>
          <span className={cn(head, "w-16 shrink-0 text-right")}>
            <T>Active</T>
          </span>
        </div>
        {sessions.length === 0 ? (
          <p className="flex h-9 items-center text-xs text-label-tertiary">
            <T>No sessions are running.</T>
          </p>
        ) : (
          sessions.map((session) => (
            <div
              key={`${session.environmentId}:${session.threadId}`}
              className="flex h-9 shrink-0 items-center gap-3 border-b border-border last:border-b-0"
            >
              <span className="flex w-3.5 shrink-0 justify-center">
                <span className="size-1.75 shrink-0 rounded-full bg-primary" />
              </span>
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId: session.environmentId, threadId: session.threadId }}
                className="min-w-0 grow truncate text-harness-nav text-label-primary hover:underline"
              >
                {session.title}
              </Link>
              <span className="w-57.5 shrink-0 truncate font-mono text-2xs text-label-secondary">
                {session.branch}
              </span>
              <span className="w-16 shrink-0 text-right text-xs text-label-secondary">
                <RelativeTime timestamp={session.activeAt} />
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
