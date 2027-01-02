import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";

// Ported from Harness `ic-core/src/meter.rs` and the standing half of `router.rs`.

/** The fill at which a session moves to a roomier account; `IC_SWITCH_AT` overrides it, as in Harness. */
export function switchAtOf(raw: string | undefined): number {
  const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value > 0 && value <= 1 ? value : 0.98;
}
export const SWITCH_AT = switchAtOf(globalThis.process?.env.IC_SWITCH_AT);
const LOW_AT = SWITCH_AT;
/** A sign-in failure keeps the account out this long; then one session tries it again. */
export const SIGN_IN_RETRY_SECONDS = 5 * 60;
/** A dry mark with no live window to say when it ends lapses this long after it was made (owner, 2026-12-19). */
export const DRY_MARK_SECONDS = 15 * 60;

export type AccountStatus = "usable" | "low" | "dry" | "needsSignIn";

export interface Window {
  /** 0..1 */
  readonly utilization: number;
  /** Epoch seconds. */
  readonly resetsAt: number;
}

export interface Meter {
  readonly fiveHour: Window | null;
  readonly sevenDay: Window | null;
  readonly status: AccountStatus;
  readonly updatedAt: number | null;
}

export const EMPTY_METER: Meter = {
  fiveHour: null,
  sevenDay: null,
  status: "usable",
  updatedAt: null,
};

const windowsOf = (meter: Meter): ReadonlyArray<Window> =>
  [meter.fiveHour, meter.sevenDay].filter((window): window is Window => window !== null);

/** A window that has reset is empty, whatever was last measured in it. */
const emptied = (window: Window | null, now: number): Window | null =>
  window !== null && window.resetsAt <= now ? { ...window, utilization: 0 } : window;
const withoutReset = (meter: Meter, now: number): Meter => ({
  ...meter,
  fiveHour: emptied(meter.fiveHour, now),
  sevenDay: emptied(meter.sevenDay, now),
});

const fullest = (meter: Meter) =>
  Math.max(0, ...windowsOf(meter).map((window) => window.utilization));
const statusByFill = (meter: Meter): AccountStatus => {
  const fill = fullest(meter);
  return fill >= 1 ? "dry" : fill >= LOW_AT ? "low" : "usable";
};

/** Overage that still pays for the turn: the limit refused nothing. */
const overageAllowed = (info: SDKRateLimitInfo) =>
  info.overageStatus === "allowed" ||
  info.overageStatus === "allowed_warning" ||
  info.isUsingOverage === true ||
  info.overageInUse === true;

/** The stream refused the turn for this limit. */
export const refusedBy = (info: SDKRateLimitInfo) =>
  !info.status.startsWith("allowed") && !overageAllowed(info);

/**
 * A rate_limit_event reports one window; an event without one keeps the last measured windows.
 * An event that lets the turn through proves the account is signed in again.
 */
export function applyRateLimit(meter: Meter, info: SDKRateLimitInfo, now: number): Meter {
  const reported: Window | null =
    info.utilization === undefined || info.resetsAt === undefined
      ? null
      : { utilization: info.utilization, resetsAt: info.resetsAt };
  const fiveHour = info.rateLimitType === "five_hour" && reported ? reported : meter.fiveHour;
  const sevenDay = info.rateLimitType === "seven_day" && reported ? reported : meter.sevenDay;
  const next = withoutReset({ ...meter, fiveHour, sevenDay, updatedAt: now }, now);
  const refused = refusedBy(info);
  if (meter.status === "needsSignIn" && refused) return next;
  const byFill = statusByFill(next);
  // "allowed_warning" and paid overage still let the turn through: only a refusal is dry.
  const status: AccountStatus =
    refused || (byFill === "dry" && !overageAllowed(info))
      ? "dry"
      : byFill !== "usable" || info.status !== "allowed"
        ? "low"
        : "usable";
  return { ...next, status };
}

const liveWindows = (meter: Meter, now: number) =>
  windowsOf(meter).filter((window) => window.resetsAt > now);

/** The dry mark of a cut turn the stream never announced: no live window says when it ends. */
const unmeasuredDry = (meter: Meter, now: number) =>
  meter.status === "dry" && meter.updatedAt !== null && liveWindows(meter, now).length === 0;

const lapsed = (meter: Meter, now: number): Meter =>
  unmeasuredDry(meter, now) && now >= meter.updatedAt! + DRY_MARK_SECONDS
    ? { ...meter, status: "usable" }
    : meter;

/**
 * The meter as it counts now: a window that has reset is empty, and a status set before the reset
 * goes with it. One set after it, such as the dry mark of a cut turn, still holds. Older versions
 * counted full windows that had reset, so a "low" beside one is theirs and goes too; a new event
 * writes such a window down as empty.
 */
export function currentMeter(raw: Meter, now: number): Meter {
  const meter = lapsed(raw, now);
  const current = withoutReset(meter, now);
  if (meter.status !== "low" && meter.status !== "dry") return current;
  const unfounded = windowsOf(meter).some(
    (window) =>
      window.resetsAt <= now &&
      (window.resetsAt > (meter.updatedAt ?? 0) ||
        (meter.status === "low" && window.utilization >= LOW_AT)),
  );
  return unfounded ? { ...current, status: statusByFill(current) } : current;
}

export function headroom(raw: Meter, now: number): number {
  const meter = currentMeter(raw, now);
  // Dry with nothing measured: unknown is not room.
  if (meter.status === "dry" && windowsOf(meter).length === 0) return 0;
  return Math.max(0, 1 - fullest(meter));
}

/** What an account can do for a session now. Ordered: a higher rank is worse. */
export type Standing = "usable" | "strained" | "out";
const RANK: Record<Standing, number> = { usable: 0, strained: 1, out: 2 };
const worse = (a: Standing, b: Standing): Standing => (RANK[a] >= RANK[b] ? a : b);

/** A failed sign-in holds until its retry time, then the account may be tried once more. */
const signInHolds = (meter: Meter, now: number) =>
  meter.status === "needsSignIn" &&
  (meter.updatedAt === null || now < meter.updatedAt + SIGN_IN_RETRY_SECONDS);

/** After its pause a failed sign-in no longer counts, and the windows alone decide. */
export function standing(raw: Meter, now: number, switchAt: number): Standing {
  const meter = currentMeter(raw, now);
  if (signInHolds(meter, now)) return "out";
  const byStatus: Standing =
    meter.status === "dry" ? "out" : meter.status === "low" ? "strained" : "usable";
  const fill = fullest(meter);
  return worse(fill >= 1 ? "out" : fill >= switchAt ? "strained" : "usable", byStatus);
}

/** When an out account becomes usable again: its full windows must reset. Null when unknown. */
export function availableAt(meter: Meter, now: number): number | null {
  if (meter.status === "needsSignIn") {
    return meter.updatedAt === null ? null : meter.updatedAt + SIGN_IN_RETRY_SECONDS;
  }
  if (unmeasuredDry(meter, now)) return meter.updatedAt! + DRY_MARK_SECONDS;
  const live = liveWindows(meter, now);
  const full = live.filter((window) => window.utilization >= 0.999);
  const from = full.length > 0 ? full : live;
  return from.length === 0 ? null : Math.max(...from.map((window) => window.resetsAt));
}

export function earliestReset(meters: ReadonlyArray<Meter>, now: number): number | null {
  const times = meters
    .map((meter) => availableAt(meter, now))
    .filter((time): time is number => time !== null);
  return times.length === 0 ? null : Math.min(...times);
}

/** The windows of a `/usage` answer that the meter keeps. */
export interface UsageSnapshot {
  readonly five_hour?: UsageSnapshotWindow | null;
  readonly seven_day?: UsageSnapshotWindow | null;
}

export interface UsageSnapshotWindow {
  /** Percent, 0..100. */
  readonly utilization: number | null;
  /** ISO 8601. */
  readonly resets_at: string | null;
}

/**
 * The `/usage` answer's `rate_limits`; it carries no status, so the status follows the fill. Two
 * marks say more than these windows: a sign-in that failed, and a refusal, which can be for a limit
 * they do not show. A fresh refusal stays as it is, so that it also ends as it would without this.
 */
export function applyUsageSnapshot(meter: Meter, limits: UsageSnapshot, now: number): Meter {
  const read = (window: UsageSnapshotWindow | null | undefined, last: Window | null) => {
    // Nobody used it yet, so it has no reset to name.
    if (window?.utilization === 0 && !window.resets_at) return { utilization: 0, resetsAt: now };
    const resetsAt = window?.resets_at ? Date.parse(window.resets_at) / 1000 : NaN;
    return window?.utilization == null || !Number.isFinite(resetsAt)
      ? last
      : { utilization: window.utilization / 100, resetsAt };
  };
  const fiveHour = read(limits.five_hour, meter.fiveHour);
  const sevenDay = read(limits.seven_day, meter.sevenDay);
  const next = withoutReset({ ...meter, fiveHour, sevenDay, updatedAt: now }, now);
  if (meter.status === "needsSignIn") return { ...next, updatedAt: meter.updatedAt };
  const measured = fiveHour !== meter.fiveHour || sevenDay !== meter.sevenDay;
  const fresh = now < (meter.updatedAt ?? 0) + DRY_MARK_SECONDS;
  if (currentMeter(meter, now).status === "dry" && fullest(next) < 1 && (fresh || !measured)) {
    return meter;
  }
  return { ...next, status: statusByFill(next) };
}
