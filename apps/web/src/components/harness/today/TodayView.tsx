import {
  type ChatAtStep,
  keyOf,
  type StepsAnswer,
} from "@t3tools/client-runtime/harness/next-steps";
import { sessionEmoji } from "@t3tools/client-runtime/harness/session-emoji";
import {
  answerNote,
  isLiveBroken,
  rowStep,
  waitingHeading,
} from "@t3tools/client-runtime/harness/step-copy";
import {
  groupByPart,
  isVerifiedLive,
  type TicketPart,
  type TodaySession,
} from "@t3tools/client-runtime/harness/ticket-groups";
import { ticketCodeOf } from "@t3tools/client-runtime/harness/ticket-code";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { SessionEmoji } from "../status/SessionEmoji";
import { ChatStepRows } from "../steps/ChatStepRows";
import { useLostComputer } from "../steps/nextSteps";
import { TicketStep } from "../steps/TicketStep";
import { StagePill } from "../tickets/StagePill";
import {
  TicketSessionButton,
  useSessionButtonColumn,
  useTicketCoordinators,
  type TicketCoordinators,
} from "../tickets/TicketSessionButton";
import type { TicketsFailure } from "../tickets/TicketsView";
import { ConfirmationHint, ProjectHint, UnplannedHint } from "./ConfirmationHint";

export type TodayState = "waiting" | "clear" | "broke" | "unknown";

export interface TodayViewProps {
  /** The long date for the top bar, e.g. "Monday, December 14". */
  readonly dayLabel: string;
  /** Whether the server told which chats wait; an empty list is an answer only then. */
  readonly answer: StepsAnswer;
  /** The computers whose chats may wait unseen. */
  readonly away?: ReadonlyArray<string>;
  readonly chats: ReadonlyArray<ChatAtStep>;
  /** What comes next in each ticket's chat, by ticket code. */
  readonly steps: ReadonlyMap<string, HarnessChatStep>;
  readonly sessions: ReadonlyArray<TodaySession>;
  readonly tickets: ReadonlyArray<TicketSummary> | null;
  readonly ticketsFailure: TicketsFailure | null;
  readonly onRetryTickets: () => void;
}

function todayState(
  props: Pick<TodayViewProps, "answer" | "chats" | "ticketsFailure">,
): TodayState {
  if (props.ticketsFailure !== null) return "broke";
  if (props.chats.length > 0) return "waiting";
  return props.answer === "told" ? "clear" : "unknown";
}

export function TodayView(props: TodayViewProps) {
  const gt = useGT();
  const m = useMessages();
  const state = todayState(props);
  const lost = useLostComputer();
  const count = props.chats.length;
  const note = answerNote(props.answer, count, props.away ?? [], m);
  // What waits stands in the top list, and nowhere below it.
  const waiting = new Set(props.chats.map(({ shell }) => ticketCodeOf(shell)));
  const asking = new Set<string>(props.chats.map(({ shell }) => keyOf(shell)));
  const tickets = (props.tickets ?? []).filter(({ code }) => !waiting.has(code));
  const sessions = props.sessions.filter((session) => !asking.has(threadKey(session)));
  // The two trade places as chats start and stop to wait; without keys an open window would close.
  const ticketsSection = <TicketsByPart key="tickets" tickets={tickets} steps={props.steps} />;
  const sessionsSection = <LiveSessions key="sessions" sessions={sessions} />;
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
          <div className="flex flex-col gap-0.5 pb-3">
            <h2 className="text-lg leading-6 font-semibold text-label-primary">
              {waitingHeading(count, props.answer, m, lost)}
            </h2>
            {note === null ? null : <p className="text-xs text-label-secondary">{note}</p>}
          </div>
          {count === 0 ? (
            <>
              {sessionsSection}
              {ticketsSection}
            </>
          ) : (
            <>
              <div
                className="flex flex-col rounded-harness-card border border-border"
                data-harness-waits=""
              >
                <ChatStepRows chats={props.chats} />
              </div>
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
          {failure.unreachable ? gt`showing last values` : failure.message}
        </p>
      </div>
      <Button size="xs" variant="outline" onClick={onRetry}>
        <T>Retry now</T>
      </Button>
    </div>
  );
}

function SectionHeader({ title }: { readonly title: string }) {
  return <p className="text-harness-nav font-semibold text-label-primary">{title}</p>;
}

export const PART_DOT: Record<TicketPart, string> = {
  brainstorm: "bg-info",
  coding: "bg-primary",
  testing: "bg-success",
  blocked: "bg-destructive",
};

export function usePartTitle(ticketPart: TicketPart): string {
  const gt = useGT();
  switch (ticketPart) {
    case "brainstorm":
      return gt`1 · Brainstorm`;
    case "coding":
      return gt`2 · Coding`;
    case "testing":
      return gt`3 · Testing & shipping`;
    case "blocked":
      return gt`Blocked`;
  }
}

function TicketsByPart({
  tickets,
  steps,
}: {
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly steps: TodayViewProps["steps"];
}) {
  const gt = useGT();
  const coordinators = useTicketCoordinators();
  const groups = groupByPart(tickets);
  if (groups.length === 0) return null;
  return (
    <section className="flex flex-col gap-2 pt-4" data-harness-tickets-by-part="">
      <SectionHeader title={gt`Tickets by part`} />
      <div className="flex flex-col overflow-clip rounded-harness-card border border-border">
        {groups.map((group) => (
          <PartGroupRows
            key={group.part}
            ticketPart={group.part}
            tickets={group.tickets}
            coordinators={coordinators}
            steps={steps}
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
  steps,
}: {
  readonly ticketPart: TicketPart;
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly coordinators: TicketCoordinators;
  readonly steps: TodayViewProps["steps"];
}) {
  const title = usePartTitle(ticketPart);
  const column = useSessionButtonColumn();
  return (
    <div data-harness-part={ticketPart}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border bg-muted px-3 text-xs">
        <span className={cn("size-2 shrink-0 rounded-full", PART_DOT[ticketPart])} />
        <span className="grow font-semibold text-label-primary">{title}</span>
        <span className="font-mono text-2xs text-label-tertiary">{tickets.length}</span>
      </div>
      {tickets.map((ticket) => (
        <div
          key={ticket.code}
          className={cn(
            "flex h-9 shrink-0 items-center gap-3 border-b border-border pe-3 hover:bg-secondary max-xl:h-12",
            isVerifiedLive(ticket) && "opacity-50",
          )}
        >
          <Link
            to="/tickets/$code"
            params={{ code: ticket.code }}
            className="flex h-full min-w-0 grow items-center gap-3 ps-3"
          >
            <span className="w-24 shrink-0 font-mono text-xs font-medium text-accent-text">
              {ticket.code}
            </span>
            <span className="flex min-w-0 grow items-baseline gap-x-2 overflow-hidden max-xl:flex-col">
              <span className="min-w-0 max-w-full truncate text-harness-nav font-medium text-label-primary">
                {ticket.title}
              </span>
              <span className="flex w-full min-w-0 items-baseline gap-2 xl:contents">
                <ConfirmationHint ticket={ticket} />
                <UnplannedHint ticket={ticket} />
                <ProjectHint ticket={ticket} />
              </span>
            </span>
            <TicketStep chat={steps.get(ticket.code) ?? null} className="w-65 max-lg:w-40" />
            <span className="flex w-32.5 shrink-0 justify-end max-lg:hidden">
              <StagePill ticket={ticket} className="rounded-md px-1.5 py-0" />
            </span>
          </Link>
          <span className={cn("flex w-20 shrink-0 justify-end", column)}>
            <TicketSessionButton
              code={ticket.code}
              coordinator={coordinators.coordinatorOf(ticket.code)}
              onDone={coordinators.refresh}
              finished={isVerifiedLive(ticket)}
            />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Also why, where the owner said yes and nothing went live. */
function DoingNow({ chat }: Pick<TodaySession, "chat">) {
  const step = chat?.step ?? null;
  const gt = useGT();
  const m = useMessages();
  const broken = step !== null && isLiveBroken(step);
  const why = broken ? step.liveBroken?.why : step?.kind === "working" ? step.why : undefined;
  const title = step === null ? gt`Working` : rowStep(step, m);
  const words = broken ? [title, why].filter(Boolean).join(" · ") : (why ?? title);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "shrink-0 truncate text-xs max-lg:hidden",
              broken ? "text-destructive" : "text-label-primary",
              why == null ? "w-46" : "w-92",
            )}
          />
        }
      >
        {words}
      </TooltipTrigger>
      <TooltipPopup className="max-w-100 whitespace-normal">{words}</TooltipPopup>
    </Tooltip>
  );
}

function LiveSessions({ sessions }: { readonly sessions: ReadonlyArray<TodaySession> }) {
  const gt = useGT();
  const head = "text-2xs leading-3.5 font-medium text-label-secondary";
  if (sessions.length === 0) return null;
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
          <span className={cn(head, "w-46 shrink-0 max-lg:hidden")}>
            <T>Doing now</T>
          </span>
          <span className={cn(head, "w-16 shrink-0 text-right")}>
            <T>Active</T>
          </span>
        </div>
        {sessions.map((session) => (
          <div
            key={`${session.environmentId}:${session.threadId}`}
            className="flex h-9 shrink-0 items-center gap-3 border-b border-border last:border-b-0"
          >
            <span className="flex w-3.5 shrink-0 justify-center">
              <SessionEmoji emoji={sessionEmoji({ state: "working", chat: session.chat })} />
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
            <DoingNow chat={session.chat} />
            <span className="w-16 shrink-0 text-right text-xs text-label-secondary">
              <RelativeTime timestamp={session.activeAt} />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
