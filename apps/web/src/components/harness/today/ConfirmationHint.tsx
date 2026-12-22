import type { TicketSummary } from "@t3tools/contracts/tickets";
import { useGT } from "gt-react";

import { confirmationUnknown } from "./todayModel";

/** A Part 1 row whose handoff could not be read: it may be confirmed and belong in Part 2 or 3. */
export function ConfirmationHint({ ticket }: { readonly ticket: TicketSummary }) {
  const gt = useGT();
  if (!confirmationUnknown(ticket)) return null;
  return (
    <span className="shrink-0 text-2xs text-label-tertiary" data-harness-confirmation-unknown="">
      {gt`unconfirmed?`}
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
