import { msg } from "gt-react";

import type { HarnessNavIconName } from "./HarnessNavIcons";

/** Harness screens not built yet; each opens the coming-soon page at `/soon/<id>`. */
const HARNESS_PLACEHOLDER_SCREENS = [
  "part-brainstorm",
  "part-coding",
  "part-testing",
  "part-blocked",
] as const;

export type HarnessPlaceholderScreen = (typeof HARNESS_PLACEHOLDER_SCREENS)[number];

export function isHarnessPlaceholderScreen(value: string): value is HarnessPlaceholderScreen {
  return (HARNESS_PLACEHOLDER_SCREENS as ReadonlyArray<string>).includes(value);
}

/** Screens that already exist in the app. */
export type HarnessRoutePath =
  | "/today"
  | "/tickets"
  | "/waiting"
  | "/sessions"
  | "/smoke-runs"
  | "/council"
  | "/accounts"
  | "/rules"
  | "/servers"
  | "/harness/usage"
  | "/harness/settings"
  | "/projects"
  | "/night-queue"
  | "/units"
  | "/client-drafts"
  | "/run-preview"
  | "/scheduled"
  | "/search"
  | "/archived";

export type HarnessNavTarget =
  | { readonly kind: "route"; readonly to: HarnessRoutePath }
  | { readonly kind: "soon"; readonly screen: HarnessPlaceholderScreen };

const route = (to: HarnessRoutePath): HarnessNavTarget => ({ kind: "route", to });
const soon = (screen: HarnessPlaceholderScreen): HarnessNavTarget => ({ kind: "soon", screen });

function harnessNavHref(target: HarnessNavTarget): string {
  return target.kind === "route" ? target.to : `/soon/${target.screen}`;
}

export type HarnessBadgeKey =
  | "waiting"
  | "tickets"
  | "projects"
  | "sessions"
  | "council"
  | "partBrainstorm"
  | "partCoding"
  | "partTesting"
  | "partBlocked"
  | "nightQueue"
  | "clientDrafts";

export type HarnessDotKey = "accounts" | "runPreview" | "settings";

export interface HarnessNavItem {
  readonly id: string;
  readonly label: string;
  readonly target: HarnessNavTarget;
  readonly icon?: HarnessNavIconName;
  /** Parts rows show a coloured dot instead of an icon. */
  readonly partTone?: "info" | "primary" | "success" | "destructive";
  readonly badge?: HarnessBadgeKey;
  /** Filled badge for counts that wait on the owner. */
  readonly badgeEmphasis?: boolean;
  readonly dot?: HarnessDotKey;
}

export const HARNESS_MAIN_NAV: ReadonlyArray<HarnessNavItem> = [
  { id: "today", label: msg("Today"), target: route("/today"), icon: "today" },
  {
    id: "waiting",
    label: msg("Waiting on you"),
    target: route("/waiting"),
    icon: "waiting",
    badge: "waiting",
    badgeEmphasis: true,
  },
  {
    id: "tickets",
    label: msg("Tickets"),
    target: route("/tickets"),
    icon: "tickets",
    badge: "tickets",
  },
  {
    id: "projects",
    label: msg("Projects"),
    target: route("/projects"),
    icon: "projects",
    badge: "projects",
  },
  {
    id: "sessions",
    label: msg("Sessions"),
    target: route("/sessions"),
    icon: "sessions",
    badge: "sessions",
  },
  { id: "smoke-runs", label: msg("Smoke runs"), target: route("/smoke-runs"), icon: "smokeRuns" },
  {
    id: "council",
    label: msg("Council"),
    target: route("/council"),
    icon: "council",
    badge: "council",
  },
  {
    id: "accounts",
    label: msg("Accounts & usage"),
    target: route("/accounts"),
    icon: "accounts",
    dot: "accounts",
  },
];

export const HARNESS_PARTS_NAV: ReadonlyArray<HarnessNavItem> = [
  {
    id: "part-brainstorm",
    label: msg("1 · Brainstorm"),
    target: soon("part-brainstorm"),
    partTone: "info",
    badge: "partBrainstorm",
  },
  {
    id: "part-coding",
    label: msg("2 · Coding"),
    target: soon("part-coding"),
    partTone: "primary",
    badge: "partCoding",
  },
  {
    id: "part-testing",
    label: msg("3 · Testing & shipping"),
    target: soon("part-testing"),
    partTone: "success",
    badge: "partTesting",
  },
  {
    id: "part-blocked",
    label: msg("Blocked"),
    target: soon("part-blocked"),
    partTone: "destructive",
    badge: "partBlocked",
  },
];

export const HARNESS_TOOLS_NAV: ReadonlyArray<HarnessNavItem> = [
  {
    id: "night-queue",
    label: msg("Night queue"),
    target: route("/night-queue"),
    icon: "nightQueue",
    badge: "nightQueue",
  },
  { id: "units", label: msg("Units board"), target: route("/units"), icon: "units" },
  {
    id: "client-drafts",
    label: msg("Client drafts"),
    target: route("/client-drafts"),
    icon: "clientDrafts",
    badge: "clientDrafts",
    badgeEmphasis: true,
  },
  {
    id: "run-preview",
    label: msg("Run & preview"),
    target: route("/run-preview"),
    icon: "runPreview",
    dot: "runPreview",
  },
  {
    id: "scheduled",
    label: msg("Scheduled"),
    target: route("/scheduled"),
    icon: "scheduled",
  },
  { id: "usage", label: msg("Usage"), target: route("/harness/usage"), icon: "usage" },
  { id: "search", label: msg("Search"), target: route("/search"), icon: "search" },
  { id: "servers", label: msg("Servers"), target: route("/servers"), icon: "servers" },
  {
    id: "archived",
    label: msg("Archived"),
    target: route("/archived"),
    icon: "archived",
  },
];

export const HARNESS_FOOTER_NAV: ReadonlyArray<HarnessNavItem> = [
  { id: "rules", label: msg("Rules & gates"), target: route("/rules"), icon: "rules" },
  {
    id: "settings",
    label: msg("Settings"),
    target: route("/harness/settings"),
    icon: "settings",
    dot: "settings",
  },
];

export const ALL_ITEMS = [
  ...HARNESS_MAIN_NAV,
  ...HARNESS_PARTS_NAV,
  ...HARNESS_TOOLS_NAV,
  ...HARNESS_FOOTER_NAV,
];

/** The nav item a path belongs to; the longest matching href wins, so Settings sub-pages stay apart. */
export function resolveActiveHarnessNavId(pathname: string): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  let best: { id: string; length: number } | null = null;
  for (const item of ALL_ITEMS) {
    const href = harnessNavHref(item.target);
    if (path !== href && !path.startsWith(`${href}/`)) continue;
    if (best === null || href.length > best.length) best = { id: item.id, length: href.length };
  }
  return best?.id ?? null;
}

export function harnessNavItemForScreen(
  screen: HarnessPlaceholderScreen,
): HarnessNavItem | undefined {
  return ALL_ITEMS.find((item) => item.target.kind === "soon" && item.target.screen === screen);
}
