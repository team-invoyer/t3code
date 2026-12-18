import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";

// Ported from Harness `ic-core/src/meter.rs` and the standing half of `router.rs`.

export const LOW_AT = 0.98;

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

/** A rate_limit_event reports one window; an event without one keeps the last measured windows. */
export function applyRateLimit(meter: Meter, info: SDKRateLimitInfo, now: number): Meter {
  const reported: Window | null =
    info.utilization === undefined || info.resetsAt === undefined
      ? null
      : { utilization: info.utilization, resetsAt: info.resetsAt };
  const fiveHour = info.rateLimitType === "five_hour" && reported ? reported : meter.fiveHour;
  const sevenDay = info.rateLimitType === "seven_day" && reported ? reported : meter.sevenDay;
  const next = { ...meter, fiveHour, sevenDay, updatedAt: now };
  if (meter.status === "needsSignIn") return next;
  const fullest = Math.max(0, ...windowsOf(next).map((window) => window.utilization));
  // "allowed_warning" still lets the turn through: only a refusal or a full window is dry.
  const allowed = info.status.startsWith("allowed");
  const status: AccountStatus =
    !allowed || fullest >= 1
      ? "dry"
      : fullest >= LOW_AT || info.status !== "allowed"
        ? "low"
        : "usable";
  return { ...next, status };
}

export function headroom(meter: Meter, now: number): number {
  // Dry with nothing measured: unknown is not room.
  if (meter.status === "dry" && windowsOf(meter).length === 0) return 0;
  const used = (window: Window | null) =>
    window !== null && window.resetsAt > now ? window.utilization : 0;
  return Math.max(0, 1 - Math.max(used(meter.fiveHour), used(meter.sevenDay)));
}

/** What an account can do for a session now. Ordered: a higher rank is worse. */
export type Standing = "usable" | "strained" | "out";
const RANK: Record<Standing, number> = { usable: 0, strained: 1, out: 2 };
export const worse = (a: Standing, b: Standing): Standing => (RANK[a] >= RANK[b] ? a : b);

/** A window that has reset since the last report no longer counts, and neither does a status it caused. */
export function standing(meter: Meter, now: number, switchAt: number): Standing {
  if (meter.status === "needsSignIn") return "out";
  const byStatus: Standing =
    meter.status === "dry" ? "out" : meter.status === "low" ? "strained" : "usable";
  const windows = windowsOf(meter);
  if (windows.length === 0) return byStatus;
  const fill = Math.max(
    0,
    ...windows.filter((window) => window.resetsAt > now).map((window) => window.utilization),
  );
  const byFill: Standing = fill >= 1 ? "out" : fill >= switchAt ? "strained" : "usable";
  return windows.some((window) => window.resetsAt <= now) ? byFill : worse(byFill, byStatus);
}

/** When an out account becomes usable again: its full windows must reset. Null when unknown. */
export function availableAt(meter: Meter, now: number): number | null {
  if (meter.status === "needsSignIn") return null;
  const live = windowsOf(meter).filter((window) => window.resetsAt > now);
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

export interface UsageSnapshotWindow {
  /** Percent, 0..100. */
  readonly utilization: number | null;
  /** ISO 8601. */
  readonly resets_at: string | null;
}

/** The `/usage` answer's `rate_limits`; it carries no status, so the status follows the fill. */
export function applyUsageSnapshot(
  meter: Meter,
  limits: {
    readonly five_hour?: UsageSnapshotWindow | null;
    readonly seven_day?: UsageSnapshotWindow | null;
  },
  now: number,
): Meter {
  const read = (window: UsageSnapshotWindow | null | undefined, last: Window | null) => {
    const resetsAt = window?.resets_at ? Date.parse(window.resets_at) / 1000 : NaN;
    return window?.utilization == null || !Number.isFinite(resetsAt)
      ? last
      : { utilization: window.utilization / 100, resetsAt };
  };
  const next = {
    ...meter,
    fiveHour: read(limits.five_hour, meter.fiveHour),
    sevenDay: read(limits.seven_day, meter.sevenDay),
    updatedAt: now,
  };
  if (meter.status === "needsSignIn") return next;
  const fullest = Math.max(
    0,
    ...windowsOf(next)
      .filter((window) => window.resetsAt > now)
      .map((window) => window.utilization),
  );
  return { ...next, status: fullest >= 1 ? "dry" : fullest >= LOW_AT ? "low" : "usable" };
}
