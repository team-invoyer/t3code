import {
  ALWAYS_RESERVED_TICKET_PREFIXES,
  type HarnessAccountView,
  type HarnessUsageWindow,
} from "@t3tools/contracts/harnessAccounts";
import type { TimestampFormat } from "@t3tools/contracts/settings";

import { formatShortTimestamp } from "~/timestampFormat";

import { MAIN_ACCOUNT_ID } from "../sessions/sessionsModel";

/** From here a 5 h window reads "near limit"; the move itself happens at `switchAt`. */
const NEAR_LIMIT_AT = 0.9;

export type AccountStanding =
  | "unconfirmed"
  | "signedOut"
  | "needsSignIn"
  | "dry"
  | "near"
  | "reserved"
  | "takesNew"
  | "room";

/** An extra signed-in account with its own folder and Chrome; Main is not one. */
export function isLogin(account: HarnessAccountView): boolean {
  return account.kind === "signedIn" && account.id !== MAIN_ACCOUNT_ID;
}

/** A login's confirmed email when somebody else is signed in there now, else null. */
export function replacedEmail(account: HarnessAccountView): string | null {
  const confirmed = account.identity?.email ?? null;
  const now = account.signedInAs ?? null;
  return isLogin(account) &&
    confirmed !== null &&
    now !== null &&
    now.trim().toLowerCase() !== confirmed.trim().toLowerCase()
    ? confirmed
    : null;
}

/** Somebody is signed in to the login whom the owner has not confirmed yet. */
export function canConfirm(account: HarnessAccountView): boolean {
  return (
    isLogin(account) &&
    (account.signedInAs ?? null) !== null &&
    (account.identity === null || replacedEmail(account) !== null)
  );
}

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

/** Why a login runs nothing; null when it may, and for any other account. */
export function loginTrouble(account: HarnessAccountView): "unconfirmed" | "signedOut" | null {
  if (!isLogin(account)) return null;
  if (account.identity === null) return "unconfirmed";
  return account.meter.status === "needsSignIn" || replacedEmail(account) !== null
    ? "signedOut"
    : null;
}

/** What an account's tickets do once it is removed, by the rules the server's router goes by. */
export function afterRemoval(
  removed: HarnessAccountView,
  accounts: ReadonlyArray<HarnessAccountView>,
): "goOn" | "goToOpen" | "chromeWaits" | "wait" {
  const prefix = removed.reservedFor;
  if (prefix === null) return "goOn";
  const left = accounts.filter(
    (account) => account.id !== removed.id && account.reservedFor === prefix,
  );
  const usable = left.filter((account) =>
    isLogin(account) ? loginTrouble(account) === null : account.meter.status !== "needsSignIn",
  );
  // A token account has no Chrome: it takes over all chats of another token account, not of a login.
  if (usable.some((account) => isLogin(account) || removed.kind === "token")) return "goOn";
  if (left.length === 0 && !ALWAYS_RESERVED_TICKET_PREFIXES.includes(prefix)) return "goToOpen";
  return usable.length > 0 ? "chromeWaits" : "wait";
}

export function accountStanding(
  account: HarnessAccountView,
  accounts: ReadonlyArray<HarnessAccountView>,
  nowSeconds: number,
): AccountStanding {
  const trouble = loginTrouble(account);
  if (trouble !== null) return trouble;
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
  for (const wanted of ["needsSignIn", "signedOut", "dry", "near"] as const) {
    const account = accounts.find(
      (entry) => accountStanding(entry, accounts, nowSeconds) === wanted,
    );
    if (account) return { account, standing: wanted };
  }
  return null;
}

/** Every ticket prefix some account is kept for, in the order of the accounts. */
export function reservedPrefixes(accounts: ReadonlyArray<HarnessAccountView>): Array<string> {
  return [...new Set(accounts.flatMap((account) => account.reservedFor ?? []))];
}

export function labels(accounts: ReadonlyArray<HarnessAccountView>): string {
  return accounts.map((account) => account.label).join(", ");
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
