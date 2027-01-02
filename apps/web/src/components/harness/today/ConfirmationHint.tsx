import { missingStart } from "@t3tools/client-runtime/harness/ticket-groups";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { useGT } from "gt-react";

/** Why a ticket whose stage is further on stands in Part 1. */
export function ConfirmationHint({ ticket }: { readonly ticket: TicketSummary }) {
  const gt = useGT();
  const missing = missingStart(ticket);
  if (missing === null) return null;
  return (
    <span className="shrink-0 text-2xs text-label-tertiary" data-harness-missing-start={missing}>
      {missing === "none" ? gt`no coding start` : gt`coding start not known`}
    </span>
  );
}

/** The ticket is listed for its open session: it is not on the day's Invoyer plan. */
export function UnplannedHint({ ticket }: { readonly ticket: TicketSummary }) {
  const gt = useGT();
  if (ticket.planned !== false) return null;
  return (
    <span className="shrink-0 text-2xs text-label-tertiary" data-harness-unplanned="">
      {gt`Not planned today`}
    </span>
  );
}

/** The project's name in what the row leaves; with room for one letter only it says nothing. */
export function ProjectHint({ ticket }: { readonly ticket: TicketSummary }) {
  if (!ticket.project) return null;
  return (
    <span className="@container min-w-0 flex-1 text-xs text-label-tertiary">
      <span className="hidden truncate @min-[3rem]:block" data-harness-ticket-project="">
        {ticket.project.name}
      </span>
    </span>
  );
}
