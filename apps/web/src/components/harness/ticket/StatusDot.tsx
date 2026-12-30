import type { TicketDetail } from "@t3tools/contracts/tickets";

import { cn } from "~/lib/utils";

/** What the owner has to know about a ticket before anything else. */
export type TicketAlert = "blocked" | "waiting";

export const ticketAlert = (
  ticket: Pick<TicketDetail, "stage">,
  /** Parked questions wait for the owner. */
  waiting: boolean,
): TicketAlert | null => (ticket.stage === 13 ? "blocked" : waiting ? "waiting" : null);

export function StatusDot({ alert }: { readonly alert: TicketAlert }) {
  return (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        alert === "blocked" ? "bg-destructive" : "bg-warning",
      )}
      data-status-dot={alert}
    />
  );
}
