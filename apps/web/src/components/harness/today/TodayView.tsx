import {
  type HarnessChatStep,
  type HarnessNextStep,
  waitsOnOwner,
} from "@t3tools/contracts/harnessSessions";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { ChatStepRows } from "../steps/ChatStepRows";
import type { ChatAtStep, StepsAnswer } from "../steps/nextSteps";
import { type StepCopy, stepCopy } from "../steps/stepCopy";
import { StagePill } from "../tickets/StagePill";
import {
  TicketSessionButton,
  useTicketCoordinators,
  type TicketCoordinators,
} from "../tickets/TicketSessionButton";
import type { TicketsFailure } from "../tickets/TicketsView";
import { answerNote, ChatsWaiting } from "../waiting/WaitingView";
import { ConfirmationHint, UnplannedHint } from "./ConfirmationHint";
import { groupByPart, type TicketPart, type TodaySession } from "./todayModel";

export type TodayState = "waiting" | "clear" | "broke" | "unknown";

export interface TodayViewProps {
  /** The long date for the top bar, e.g. "Monday, December 14". */
  readonly dayLabel: string;
  /** Whether the server told which chats wait; an empty list is an answer only then. */
  readonly answer: StepsAnswer;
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
  const state = todayState(props);
  const count = props.chats.length;
  const note = answerNote(props.answer, count, gt);
  const ticketsSection = (
    <TicketsByPart tickets={props.tickets ?? []} steps={props.steps} answer={props.answer} />
  );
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
          <div className="flex flex-col gap-0.5 pb-3">
            <h2 className="text-lg leading-6 font-semibold text-label-primary">
              <ChatsWaiting count={count} answer={props.answer} />
            </h2>
            {note === null ? null : <p className="text-xs text-label-secondary">{note}</p>}
          </div>
          {count === 0 ? (
            <>
              {props.answer === "told" ? <AllClear /> : null}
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

function TicketsByPart({
  tickets,
  steps,
  answer,
}: {
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly steps: TodayViewProps["steps"];
  readonly answer: StepsAnswer;
}) {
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
            steps={steps}
            answer={answer}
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
  answer,
}: {
  readonly ticketPart: TicketPart;
  readonly tickets: ReadonlyArray<TicketSummary>;
  readonly coordinators: TicketCoordinators;
  readonly steps: TodayViewProps["steps"];
  readonly answer: StepsAnswer;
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
            <TicketStep chat={steps.get(ticket.code) ?? null} answer={answer} />
            <span className="flex w-32.5 shrink-0 justify-end max-lg:hidden">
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

/** What comes next in a ticket's chat, in the words of its bar. */
function TicketStep({
  chat,
  answer,
}: {
  readonly chat: HarnessChatStep | null;
  readonly answer: StepsAnswer;
}) {
  const gt = useGT();
  const locale = useLocale();
  const waits = chat !== null && waitsOnOwner(chat);
  return (
    <span
      className={cn(
        "w-65 shrink-0 truncate text-xs max-lg:w-40",
        waits ? "font-medium text-warning" : "text-label-secondary",
      )}
      data-harness-ticket-step={chat?.step.kind ?? ""}
    >
      {chat === null
        ? // Without the server's answer nobody knows; the heading says so.
          answer === "told" || answer === "partial"
          ? gt`No chat yet`
          : null
        : chat.asideUntil !== null
          ? gt`Put aside`
          : waits
            ? gt`You: ${{ step: withinSentence(chat.step, stepCopy(chat.step, gt), locale) }}`
            : chat.step.kind === "working" && chat.step.plan !== null
              ? gt`Working · step ${{ step: chat.step.plan.step }} of ${{ of: chat.step.plan.of }}`
              : stepCopy(chat.step, gt).title}
    </span>
  );
}

/** English goes on in lower case after "You:"; other languages keep their own capitals. */
function withinSentence(step: HarnessNextStep, { title, short }: StepCopy, locale: string) {
  const text = step.kind === "ask" ? short : title;
  return locale.startsWith("en") && /^[A-Z][a-z]/u.test(text)
    ? text[0]!.toLowerCase() + text.slice(1)
    : text;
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
          <span className={cn(head, "w-46 shrink-0 max-lg:hidden")}>
            <T>Doing now</T>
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
              <span className="w-46 shrink-0 truncate text-xs text-label-primary max-lg:hidden">
                {session.step === null ? gt`Working` : stepCopy(session.step, gt).title}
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
