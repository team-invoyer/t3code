// oxlint-disable effecttsgo/global-date -- a reset time is shown on the owner's clock.
import {
  ALWAYS_RESERVED_TICKET_PREFIXES,
  type HarnessAccountView,
  type HarnessOpenAiAccount,
} from "@t3tools/contracts/harnessAccounts";
import { type M, msg } from "gt-i18n";

/** The account of the shared ~/.claude; threads with no placement run on it. */
export const MAIN_ACCOUNT_ID = "main";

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

/** `resetsAt` is null when the provider did not say. */
export interface UsageWindow {
  readonly utilization: number;
  readonly resetsAt: number | null;
}

/** A window that has reset counts as empty. */
export function windowShare(window: UsageWindow | null, nowSeconds: number): number {
  return window === null || (window.resetsAt !== null && window.resetsAt <= nowSeconds)
    ? 0
    : window.utilization;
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

export type OpenAiStanding =
  | { readonly state: Exclude<HarnessOpenAiAccount["state"], "signedIn"> | "near" | "room" }
  /** `until` is when the last full limit resets; null when that is not known. */
  | { readonly state: "noRoom"; readonly until: number | null };

/** Whether the security reviews have room on the OpenAI account. */
export function openAiStanding(account: HarnessOpenAiAccount, nowSeconds: number): OpenAiStanding {
  if (account.state !== "signedIn") return { state: account.state };
  const windows = account.windows ?? [];
  const full = windows.filter((window) => windowShare(window, nowSeconds) >= 1);
  if (full.length > 0) {
    const resets = full.flatMap((window) => window.resetsAt ?? []);
    return {
      state: "noRoom",
      until: resets.length === full.length ? Math.max(...resets) : null,
    };
  }
  return {
    state: windows.some((window) => windowShare(window, nowSeconds) >= NEAR_LIMIT_AT)
      ? "near"
      : "room",
  };
}

/** Who the reviews run as, in a few words, and what the owner should know when they can't. */
export function openAiCopy(
  standing: OpenAiStanding,
  resolve: M,
  /** A reset time as the app shows it. */
  timeOf: (resetsAt: number) => string,
): {
  readonly tone: "good" | "warn" | "bad" | "plain";
  readonly short: string;
  readonly note: string | null;
} {
  switch (standing.state) {
    case "notInstalled":
      return {
        tone: "plain",
        short: resolve(msg`Codex not installed`),
        note: resolve(msg`Claude does the security reviews.`),
      };
    case "signedOut":
      return {
        tone: "bad",
        short: resolve(msg`Signed out`),
        note: resolve(msg`Claude does the security reviews.`),
      };
    case "otherSignIn":
      return {
        tone: "warn",
        short: resolve(msg`Not ChatGPT`),
        note: resolve(msg`Each review costs extra.`),
      };
    case "noRoom":
      return standing.until === null
        ? {
            tone: "bad",
            short: resolve(msg`No room`),
            note: resolve(msg`Claude does the security reviews.`),
          }
        : {
            tone: "bad",
            short: resolve(msg`No room until ${{ time: timeOf(standing.until) }}`),
            note: resolve(msg`Claude does the security reviews.`),
          };
    case "near":
      return { tone: "warn", short: resolve(msg`Near limit`), note: null };
    case "room":
      return { tone: "good", short: resolve(msg`Signed in`), note: null };
  }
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
  /** An ISO time as the app shows a time of day. */
  formatTime: (iso: string) => string,
  locale: string,
): string {
  const date = new Date(resetsAt * 1000);
  return resetsAt - nowSeconds < 24 * 3600
    ? formatTime(date.toISOString())
    : new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date);
}

/** Ticket prefixes are stored upper case without the dash; the screen shows them as `ABC-*`. */
export function ticketPattern(reservedFor: string): string {
  return `${reservedFor}-*`;
}

export function normalisePrefix(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/-?\*?$/, "");
}
