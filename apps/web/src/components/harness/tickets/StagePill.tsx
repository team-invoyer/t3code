import { stageTone, type StageTone } from "@t3tools/client-runtime/harness/ticket-groups";
import type { TicketSummary } from "@t3tools/contracts/tickets";

import { cn } from "~/lib/utils";

const TONE: Record<StageTone, string> = {
  info: "bg-info-subtle text-info",
  accent: "bg-accent-subtle text-accent-text",
  success: "bg-success-subtle text-success",
  destructive: "bg-destructive-subtle text-destructive",
};

/** Invoyer's stage number and label, coloured by part. */
export function StagePill({
  ticket,
  className,
}: {
  readonly ticket: Pick<TicketSummary, "stage" | "stageLabel">;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex rounded-full px-1.75 py-px text-2xs leading-4 font-medium whitespace-nowrap",
        TONE[stageTone(ticket.stage)],
        className,
      )}
    >
      {ticket.stageLabel ? `${ticket.stage} ${ticket.stageLabel}` : ticket.stage}
    </span>
  );
}
