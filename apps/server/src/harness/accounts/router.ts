import { ALWAYS_RESERVED_TICKET_PREFIXES } from "@t3tools/contracts/harnessAccounts";

import {
  availableAt,
  earliestReset,
  headroom,
  standing,
  SWITCH_AT,
  type Meter,
  type Standing,
} from "./meter.ts";

// Ported from Harness `server/src/services/router.rs` and the decision half of
// `supervisor.rs` (place, plan). The decisions are pure; AccountRouter applies them.

export { SWITCH_AT };
export const ROLLOVER_AT = 0.8;
export const MAIN_ACCOUNT_ID = "main";

export interface Account {
  readonly id: string;
  readonly label: string;
  /**
   * `signedIn` runs on the CLI's own claude.ai login: it carries no token and has Chrome. Main is
   * the one of the shared ~/.claude; any other is a login with a folder and a Chrome of its own.
   */
  readonly kind: "signedIn" | "token";
  /** A ticket prefix such as "BRC": the account takes only that prefix's tickets, and they only it. */
  readonly reservedFor: string | null;
  /**
   * Who the account signs in as. For Main it is read live, for a login it is who the owner
   * confirmed. A reserved token account is recognised by it when Chrome is signed in as it.
   */
  readonly identity: Identity | null;
  readonly meter: Meter;
}

export interface Identity {
  readonly email: string | null;
  readonly organizationId: string | null;
}

/** Either field is enough: the owner may have typed a token account's only in part. */
const sameIdentity = (a: Identity | null, b: Identity | null) =>
  a !== null &&
  b !== null &&
  ((a.email !== null &&
    b.email !== null &&
    a.email.trim().toLowerCase() === b.email.trim().toLowerCase()) ||
    (a.organizationId !== null &&
      b.organizationId !== null &&
      a.organizationId === b.organizationId));

/** Both fields, both equal: in one organization there are other people too. */
export const isConfirmed = (confirmed: Identity | null, live: Identity | null): boolean =>
  confirmed !== null &&
  live !== null &&
  confirmed.email !== null &&
  confirmed.organizationId !== null &&
  confirmed.email.trim().toLowerCase() === live.email?.trim().toLowerCase() &&
  confirmed.organizationId === live.organizationId;

/** An extra signed-in account with its own Claude folder and Chrome profile. */
export const isLogin = (account: Account): boolean =>
  account.kind === "signedIn" && account.id !== MAIN_ACCOUNT_ID;

/**
 * False for a login nobody confirmed or that is marked signed out. Read from the stored status:
 * `standing` lets the mark lapse, and a chat would start on it, fail and start again.
 */
export const isUsableLogin = (account: Account): boolean =>
  !isLogin(account) || (account.identity !== null && account.meter.status !== "needsSignIn");

/**
 * An open signed-in account is reserved like the account it is signed in as: when Main is
 * signed into the BRC account, it runs BRC main sessions and nothing else.
 */
function resolveReservations(accounts: ReadonlyArray<Account>): ReadonlyArray<Account> {
  return accounts.map((account) => {
    if (account.kind !== "signedIn" || account.reservedFor !== null) return account;
    const twin = accounts.find(
      (other) =>
        other.id !== account.id &&
        other.reservedFor !== null &&
        (isLogin(other) ? isConfirmed : sameIdentity)(other.identity, account.identity),
    );
    return twin === undefined ? account : { ...account, reservedFor: twin.reservedFor };
  });
}

export interface Candidate {
  readonly id: string;
  readonly standing: Standing;
  readonly headroom: number;
  readonly running: number;
}

export type Choice =
  | { readonly _tag: "Account"; readonly id: string }
  /** Nothing can take a session; the earliest time something might, when known. */
  | { readonly _tag: "Wait"; readonly until: number | null }
  | { readonly _tag: "NoEligibleAccount"; readonly reason: string };

export interface SessionNeeds {
  readonly ticketCode: string | null;
  /** Chrome and its 1Password sign-ins come with the claude.ai login; a token account has neither. */
  readonly chrome: boolean;
}

/** Whether an account's Chrome answered when a chat last used it; `at` is epoch seconds. */
export interface ChromeSeen {
  readonly state: "answered" | "missing";
  readonly at: number;
}

export const CHROME_TOOLS = "mcp__claude-in-chrome__";

/** What a Chrome tool's result says about the account's Chrome; null when it says nothing. */
export function chromeAnswer(result: {
  readonly tool: string;
  readonly output: string;
  readonly isError: boolean;
}): ChromeSeen["state"] | null {
  if (!result.tool.startsWith(CHROME_TOOLS)) return null;
  if (result.output.includes("Browser extension is not connected")) return "missing";
  if (result.isError) return null;
  // Asking which browsers there are is no error when there are none.
  return result.tool === `${CHROME_TOOLS}list_connected_browsers` && result.output.trim() === "[]"
    ? "missing"
    : "answered";
}

const SAME = 1e-9;

const better = (a: Candidate, b: Candidate): number =>
  Math.abs(a.headroom - b.headroom) > SAME
    ? b.headroom - a.headroom
    : a.running - b.running || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Most headroom; a tie goes to the fewest running sessions, then the oldest. Out accounts are skipped. */
export function pick(candidates: ReadonlyArray<Candidate>): string | null {
  const usable = candidates.filter((candidate) => candidate.standing !== "out");
  return usable.length === 0 ? null : [...usable].sort(better)[0]!.id;
}

/** Where a session on `current` should go at a turn end: a better account that is not in trouble itself. */
export function switchTarget(current: Candidate, others: ReadonlyArray<Candidate>): string | null {
  if (current.standing === "usable") return null;
  return pick(
    others.filter(
      (other) =>
        other.standing !== "out" &&
        other.headroom > current.headroom &&
        (current.standing === "out" || other.standing === "usable"),
    ),
  );
}

/** A session is moved or rolled over only when it is idle and nothing is in flight. */
export function canRelocate(input: {
  readonly idle: boolean;
  readonly openPrompts: boolean;
  readonly backgroundWork: boolean;
  readonly busy: boolean;
}): boolean {
  return input.idle && !input.openPrompts && !input.backgroundWork && !input.busy;
}

const ticketPrefix = (ticketCode: string | null) =>
  ticketCode
    ?.trim()
    .toUpperCase()
    .match(/^([A-Z]+)-\d+(-\d+)?$/)?.[1] ?? null;

/** Why an account may not take a session with these needs; null when it may. */
export function refusal(account: Account, needs: SessionNeeds): string | null {
  const prefix = ticketPrefix(needs.ticketCode);
  if (needs.chrome && account.kind === "token") {
    return `${account.label} has no Chrome; Chrome sessions stay on the signed-in account`;
  }
  if (account.reservedFor !== null && account.reservedFor !== prefix) {
    return `${account.label} takes only ${account.reservedFor}-* tickets`;
  }
  return null;
}

const isReserved = (accounts: ReadonlyArray<Account>, prefix: string | null): prefix is string =>
  prefix !== null &&
  (ALWAYS_RESERVED_TICKET_PREFIXES.includes(prefix) ||
    accounts.some((account) => account.reservedFor === prefix));

/** The accounts the rules allow, a login that is signed out included. */
function permitted(all: ReadonlyArray<Account>, needs: SessionNeeds): ReadonlyArray<Account> {
  const accounts = resolveReservations(all);
  const prefix = ticketPrefix(needs.ticketCode);
  const reserved = isReserved(accounts, prefix);
  return accounts.filter(
    (account) => refusal(account, needs) === null && (!reserved || account.reservedFor === prefix),
  );
}

/** The accounts a session may run on. A reserved prefix's tickets run only on its accounts. */
export const eligible = (
  all: ReadonlyArray<Account>,
  needs: SessionNeeds,
): ReadonlyArray<Account> => permitted(all, needs).filter(isUsableLogin);

/** The login these needs lack: the one they would run on, were it signed in. */
export const signedOutLogin = (
  all: ReadonlyArray<Account>,
  needs: SessionNeeds,
  placedOn?: string,
): Account | undefined => {
  const lost = permitted(all, needs).filter((account) => !isUsableLogin(account));
  return lost.find((account) => account.id === placedOn) ?? lost[0];
};

export const signedOutReason = (login: Account): string =>
  `The ${login.label} login is signed out. Sign it in under Accounts & usage`;

/**
 * Where a chat that needs Chrome stays: its pages and site sign-ins are in the Chrome of the
 * account it started on. Null when it needs none, or may not use that account at all.
 */
export function stay(
  accounts: ReadonlyArray<Account>,
  needs: SessionNeeds,
  placedOn: string | undefined,
  now: number,
  switchAt = SWITCH_AT,
): Choice | null {
  if (!needs.chrome) return null;
  const placed = permitted(accounts, needs).find((account) => account.id === placedOn);
  if (placed === undefined) return null;
  if (!isUsableLogin(placed)) {
    return { _tag: "NoEligibleAccount", reason: signedOutReason(placed) };
  }
  return standing(placed.meter, now, switchAt) === "out"
    ? { _tag: "Wait", until: availableAt(placed.meter, now) }
    : { _tag: "Account", id: placed.id };
}

function candidates(
  accounts: ReadonlyArray<Account>,
  running: ReadonlyMap<string, number>,
  now: number,
  switchAt = SWITCH_AT,
): ReadonlyArray<Candidate> {
  return accounts.map((account) => ({
    id: account.id,
    standing: standing(account.meter, now, switchAt),
    headroom: headroom(account.meter, now),
    running: running.get(account.id) ?? 0,
  }));
}

export function choose(
  accounts: ReadonlyArray<Account>,
  needs: SessionNeeds,
  running: ReadonlyMap<string, number>,
  now: number,
  switchAt = SWITCH_AT,
): Choice {
  const allowed = eligible(accounts, needs);
  if (allowed.length === 0) {
    const lost = signedOutLogin(accounts, needs);
    if (lost !== undefined) return { _tag: "NoEligibleAccount", reason: signedOutReason(lost) };
    const prefix = ticketPrefix(needs.ticketCode);
    return {
      _tag: "NoEligibleAccount",
      reason: isReserved(accounts, prefix)
        ? needs.chrome
          ? `${prefix} tickets are tested on a ${prefix} login with Chrome. Add it in Accounts & usage`
          : `${prefix}-* tickets run only on an account reserved for ${prefix}`
        : needs.chrome
          ? "Chrome is signed into an account reserved for other tickets"
          : "no account may take this session",
    };
  }
  const id = pick(candidates(allowed, running, now, switchAt));
  return id === null
    ? {
        _tag: "Wait",
        until: earliestReset(
          allowed.map((account) => account.meter),
          now,
        ),
      }
    : { _tag: "Account", id };
}

export type Relocation =
  | {
      readonly _tag: "Move";
      readonly to: string;
      readonly reason: "limitRefused" | "accountLow";
      /** The turn was cut by a limit: the session resumes with CONTINUE_AFTER_LIMIT. */
      readonly continuation: boolean;
    }
  | { readonly _tag: "Wait"; readonly until: number | null };

export interface TurnEndPlan {
  readonly relocation: Relocation | null;
  /** The context fill that calls for a fresh session, when it does. */
  readonly rollover: number | null;
}

/**
 * After a turn: move away from a limit, or roll over at 80% context. A pin holds only while
 * its account has room: a pinned session is not moved at 98%, but a limit hit moves it too
 * (owner, 2026-12-19). A session with nowhere to go waits for the earliest reset.
 */
export function planTurnEnd(input: {
  readonly accounts: ReadonlyArray<Account>;
  readonly current: string;
  readonly needs: SessionNeeds;
  readonly pinned: boolean;
  readonly limitHit: boolean;
  readonly fill: number | null;
  readonly running: ReadonlyMap<string, number>;
  readonly now: number;
  readonly switchAt?: number;
  readonly rolloverAt?: number;
}): TurnEndPlan {
  const rollover =
    input.fill !== null && input.fill >= (input.rolloverAt ?? ROLLOVER_AT) ? input.fill : null;
  if (input.pinned && !input.limitHit) return { relocation: null, rollover };
  const all = candidates(input.accounts, input.running, input.now, input.switchAt);
  const current = all.find((candidate) => candidate.id === input.current);
  if (current === undefined) return { relocation: null, rollover };
  const stays = stay(input.accounts, input.needs, current.id, input.now, input.switchAt) !== null;
  const allowed = new Set(
    stays ? [] : eligible(input.accounts, input.needs).map((account) => account.id),
  );
  const others = all.filter(
    (candidate) => candidate.id !== current.id && allowed.has(candidate.id),
  );
  if (input.limitHit) {
    const to = pick(others);
    return {
      relocation:
        to === null
          ? {
              _tag: "Wait",
              until: earliestReset(
                input.accounts
                  .filter((account) => allowed.has(account.id) || account.id === current.id)
                  .map((account) => account.meter),
                input.now,
              ),
            }
          : { _tag: "Move", to, reason: "limitRefused", continuation: true },
      rollover: null,
    };
  }
  const to = switchTarget(current, others);
  return {
    relocation:
      to === null ? null : { _tag: "Move", to, reason: "accountLow", continuation: false },
    rollover,
  };
}
