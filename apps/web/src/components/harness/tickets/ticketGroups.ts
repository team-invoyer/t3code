import type { TicketSummary } from "@t3tools/contracts/tickets";

export type TicketDayState = "open" | "done" | "failed";

/** Failed is a daily status, not a flag, so it is read from Invoyer's label. */
export function ticketDayState(ticket: TicketSummary): TicketDayState {
  if (ticket.dailyStatusLabel?.trim().toLowerCase() === "failed") return "failed";
  return ticket.finished ? "done" : "open";
}

export interface SeverityGroup {
  readonly label: string | null;
  readonly tickets: ReadonlyArray<TicketSummary>;
}

/** Groups in Invoyer's label order ("Sev 1" … "Sev 3", "Sev E"); tickets without one come last. */
export function groupBySeverity(tickets: ReadonlyArray<TicketSummary>): SeverityGroup[] {
  const groups = new Map<string | null, TicketSummary[]>();
  for (const ticket of tickets) {
    const list = groups.get(ticket.severityLabel);
    if (list) list.push(ticket);
    else groups.set(ticket.severityLabel, [ticket]);
  }
  return [...groups.entries()]
    .map(([label, list]) => ({ label, tickets: list }))
    .toSorted((a, b) => {
      if (a.label === null) return b.label === null ? 0 : 1;
      if (b.label === null) return -1;
      return a.label.localeCompare(b.label, "en", { numeric: true });
    });
}

export interface TicketTotals {
  readonly scheduled: number;
  readonly open: number;
  readonly done: number;
  readonly failed: number;
}

export function ticketTotals(tickets: ReadonlyArray<TicketSummary>): TicketTotals {
  const totals = { scheduled: tickets.length, open: 0, done: 0, failed: 0 };
  for (const ticket of tickets) totals[ticketDayState(ticket)] += 1;
  return totals;
}

/** Paper's severity dots for the labels Invoyer uses today. */
const SEVERITY_DOT: Record<string, string> = {
  "sev 1": "bg-destructive",
  "sev 2": "bg-[#E8710A]",
  "sev 3": "bg-[#D4A20B]",
  "sev e": "bg-[#0F8A86]",
};

export function severityDotClass(label: string | null): string {
  return (label && SEVERITY_DOT[label.toLowerCase()]) || "bg-label-tertiary";
}

export type StageTone = "info" | "accent" | "success" | "destructive";

/** 1–4 Brainstorm, 5–6 Coding, 7–12 Testing & shipping, 13 Blocked. */
export function stageTone(stage: number): StageTone {
  if (stage >= 13) return "destructive";
  if (stage >= 7) return "success";
  if (stage >= 5) return "accent";
  return "info";
}

/** `YYYY-MM-DD` in local time, the form Invoyer's schedule takes. */
export function localIsoDate(at: Date | number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function shiftIsoDate(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  return localIsoDate(new Date(year!, month! - 1, day! + days));
}

export function isoDateToLocal(iso: string): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
}
