import { parkedQueue } from "@t3tools/client-runtime/harness/ticket-detail";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import type { HarnessParkedAnswer, HarnessTicketUnits } from "@t3tools/contracts/harnessUnits";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { TicketParkedCard, type AnswerOutcome } from "./TicketParkedCard";
import { TicketRail, type TicketRailProps } from "./TicketRail";
import { TicketStageBar } from "./TicketStageBar";
import { TicketUnitsList } from "./TicketUnitsList";

export interface TicketDetailViewProps extends Omit<TicketRailProps, "waiting"> {
  /** Null until the units board answers (or while it is not wired). */
  readonly units: HarnessTicketUnits | null;
  /** What a unit's own chat asks the owner, by unit id. */
  readonly asking: ReadonlyMap<string, HarnessNextStep>;
  readonly onAnswerParked:
    | ((answers: ReadonlyArray<HarnessParkedAnswer>) => Promise<AnswerOutcome>)
    | null;
}

/** "02 / 07 Ticket detail": the body beside its rail, under the shell's top bar. */
export function TicketDetailView(props: TicketDetailViewProps) {
  const gt = useGT();
  const { ticket } = props;
  const blocked = ticket.stage === 13;
  const questions = parkedQueue(props.units, ticket.handoff);
  const meta = [
    ticket.project?.name,
    ticket.parentCode === null ? null : gt`Subtask of ${{ parent: ticket.parentCode }}`,
  ]
    .filter((part) => part != null)
    .join(" · ");
  return (
    <div
      className="flex min-h-0 grow overflow-hidden rounded-xl bg-card text-label-primary"
      data-harness-content=""
    >
      <div className="flex min-w-0 grow flex-col overflow-y-auto px-6 py-5 text-xs">
        <header className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            {meta === "" ? null : <p className="text-label-tertiary">{meta}</p>}
            <span
              className={cn(
                "rounded-md px-1.5 text-2xs leading-4 font-medium",
                blocked
                  ? "bg-destructive-subtle text-destructive"
                  : "bg-secondary text-label-secondary",
              )}
            >
              {blocked
                ? ticket.blockedReason === null
                  ? gt`13 Blocked`
                  : gt`13 Blocked · ${{ reason: ticket.blockedReason }}`
                : ticket.stageLabel === null
                  ? `${ticket.stage}`
                  : `${ticket.stage} ${ticket.stageLabel}`}
            </span>
          </div>
          <h2 className="text-lg leading-6 font-semibold tracking-tight">{ticket.title}</h2>
          {ticket.handoff.nextAction === null ? null : (
            <p className="text-label-secondary">
              {gt`Next: ${{ next: ticket.handoff.nextAction }}`}
            </p>
          )}
        </header>
        <TicketStageBar stage={ticket.stage} stageBeforeBlock={null} />
        {questions.length === 0 ? null : (
          <TicketParkedCard
            key={[ticket.code, ...questions.map((entry) => entry.question)].join("\n")}
            questions={questions}
            onSubmit={props.units?.coordinatorThreadId == null ? null : props.onAnswerParked}
            writesOff={props.writesOff}
          />
        )}
        <TicketUnitsList units={props.units?.units ?? []} asking={props.asking} />
      </div>
      <TicketRail {...props} waiting={questions.length > 0} />
    </div>
  );
}
