import type { HarnessAccountView, HarnessUsageWindow } from "@t3tools/contracts/harnessAccounts";
import type { TimestampFormat } from "@t3tools/contracts/settings";

import { formatShortTimestamp } from "~/timestampFormat";

/** From here a 5 h window reads "near limit"; the move itself happens at `switchAt`. */
const NEAR_LIMIT_AT = 0.9;

export type AccountStanding = "needsSignIn" | "dry" | "near" | "reserved" | "takesNew" | "room";

/** A window that has reset counts as empty. */
export function windowShare(window: HarnessUsageWindow | null, nowSeconds: number): number {
  return window === null || window.resetsAt <= nowSeconds ? 0 : window.utilization;
}

function headroom(account: HarnessAccountView, nowSeconds: number): number {
  return (
    1 -
    Math.max(
      windowShare(account.meter.fiveHour, nowSeconds),
      windowShare(account.meter.sevenDay, nowSeconds),
    )
  );
}

function isNear(account: HarnessAccountView, nowSeconds: number): boolean {
  return (
    account.meter.status === "low" ||
    windowShare(account.meter.fiveHour, nowSeconds) >= NEAR_LIMIT_AT
  );
}

/** The unreserved account the router would give new work to: most headroom, usable. */
export function roomiest(
  accounts: ReadonlyArray<HarnessAccountView>,
  nowSeconds: number,
): HarnessAccountView | null {
  let best: HarnessAccountView | null = null;
  for (const account of accounts) {
    if (account.reservedFor !== null) continue;
    if (account.meter.status === "dry" || account.meter.status === "needsSignIn") continue;
    if (best === null || headroom(account, nowSeconds) > headroom(best, nowSeconds)) best = account;
  }
  return best;
}

export function accountStanding(
  account: HarnessAccountView,
  accounts: ReadonlyArray<HarnessAccountView>,
  nowSeconds: number,
): AccountStanding {
  if (account.meter.status === "needsSignIn") return "needsSignIn";
  if (account.meter.status === "dry") return "dry";
  if (isNear(account, nowSeconds)) return "near";
  if (account.reservedFor !== null) return "reserved";
  return roomiest(accounts, nowSeconds)?.id === account.id ? "takesNew" : "room";
}

/** The account the headline is about: the first one out, then the first one near its limit. */
export function accountInTrouble(
  accounts: ReadonlyArray<HarnessAccountView>,
  nowSeconds: number,
): { readonly account: HarnessAccountView; readonly standing: AccountStanding } | null {
  for (const wanted of ["needsSignIn", "dry", "near"] as const) {
    const account = accounts.find(
      (entry) => accountStanding(entry, accounts, nowSeconds) === wanted,
    );
    if (account) return { account, standing: wanted };
  }
  return null;
}

export function initialOf(label: string): string {
  return (label.trim()[0] ?? "?").toUpperCase();
}

export function percent(share: number): number {
  return Math.round(Math.min(1, Math.max(0, share)) * 100);
}

/** "17:40" when the reset is within a day, else the short weekday ("Thu"). */
export function resetLabel(
  resetsAt: number,
  nowSeconds: number,
  timestampFormat: TimestampFormat,
  locale: string,
): string {
  const date = new Date(resetsAt * 1000);
  return resetsAt - nowSeconds < 24 * 3600
    ? formatShortTimestamp(date.toISOString(), timestampFormat)
    : new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date);
}

/** Ticket prefixes are stored upper case without the dash; the screen shows them as `BRC-*`. */
export function ticketPattern(reservedFor: string): string {
  return `${reservedFor}-*`;
}

export function normalisePrefix(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/-?\*?$/, "");
}
