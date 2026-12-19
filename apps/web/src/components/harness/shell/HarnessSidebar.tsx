import { Link, useLocation } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { harnessNavIcons } from "./HarnessNavIcons";
import {
  HARNESS_FOOTER_NAV,
  HARNESS_MAIN_NAV,
  HARNESS_PARTS_NAV,
  HARNESS_TOOLS_NAV,
  resolveActiveHarnessNavId,
  type HarnessBadgeKey,
  type HarnessDotKey,
  type HarnessNavItem,
} from "./harnessNav";

export type HarnessTone = "success" | "warning" | "destructive";

export interface HarnessAccountMeter {
  readonly name: string;
  /** Share of the 5 h window used, 0–100. */
  readonly percent: number;
}

export interface HarnessSidebarStatus {
  /** The units line, e.g. "2 units waiting". */
  readonly units?: { readonly text: string; readonly tone: HarnessTone };
  readonly accounts?: ReadonlyArray<HarnessAccountMeter>;
  /** Shown only while a connection is broken (Invoyer unreachable, Chrome disconnected). */
  readonly connectionProblem?: string;
}

export interface HarnessSidebarProps {
  readonly badges?: Partial<Record<HarnessBadgeKey, number>>;
  readonly dots?: Partial<Record<HarnessDotKey, HarnessTone>>;
  readonly status?: HarnessSidebarStatus;
  /** Second brand line, e.g. "karolis · MacBook Pro". */
  readonly hostLabel?: string;
  readonly userName?: string;
  /** Room for the macOS window controls above the brand. */
  readonly titlebarInset?: boolean;
}

const DOT_TONE: Record<HarnessTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

const PART_TONE: Record<NonNullable<HarnessNavItem["partTone"]>, string> = {
  info: "bg-info",
  primary: "bg-primary",
  success: "bg-success",
  destructive: "bg-destructive",
};

const METER_WARNING_PERCENT = 80;

function NavRow({
  item,
  active,
  badges,
  dots,
}: {
  readonly item: HarnessNavItem;
  readonly active: boolean;
  readonly badges: HarnessSidebarProps["badges"];
  readonly dots: HarnessSidebarProps["dots"];
}) {
  const m = useMessages();
  const count = item.badge ? badges?.[item.badge] : undefined;
  const dot = item.dot ? dots?.[item.dot] : undefined;
  const content: ReactNode = (
    <>
      {item.partTone ? (
        <span className="flex w-4 shrink-0 justify-center">
          <span className={cn("size-2 rounded-full", PART_TONE[item.partTone])} />
        </span>
      ) : item.icon ? (
        <span className={active ? "text-primary" : "text-label-secondary"}>
          {harnessNavIcons[item.icon]}
        </span>
      ) : null}
      <span className="min-w-0 grow truncate">{m(item.label)}</span>
      {count !== undefined && count > 0 ? (
        item.badgeEmphasis ? (
          <span className="flex h-4 min-w-4 items-center justify-center rounded-lg bg-primary px-1.25 text-2xs font-semibold text-card">
            {count}
          </span>
        ) : (
          <span className="text-2xs text-label-secondary">{count}</span>
        )
      ) : null}
      {dot ? <span className={cn("size-2 shrink-0 rounded-full", DOT_TONE[dot])} /> : null}
    </>
  );
  const className = cn(
    "flex h-6.5 shrink-0 items-center gap-2 rounded-harness-row px-2 text-harness-nav outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    active
      ? "bg-accent-subtle font-medium text-accent-text"
      : "text-label-primary hover:bg-secondary",
  );
  const ariaCurrent = active ? ("page" as const) : undefined;
  const target = item.target;
  return target.kind === "route" ? (
    <Link
      to={target.to}
      activeOptions={{ exact: true }}
      aria-current={ariaCurrent}
      className={className}
      data-harness-nav={item.id}
    >
      {content}
    </Link>
  ) : (
    <Link
      to="/soon/$screen"
      params={{ screen: target.screen }}
      activeOptions={{ exact: true }}
      aria-current={ariaCurrent}
      className={className}
      data-harness-nav={item.id}
    >
      {content}
    </Link>
  );
}

function NavGroup({
  label,
  items,
  activeId,
  badges,
  dots,
}: {
  readonly label?: string;
  readonly items: ReadonlyArray<HarnessNavItem>;
  readonly activeId: string | null;
  readonly badges: HarnessSidebarProps["badges"];
  readonly dots: HarnessSidebarProps["dots"];
}) {
  return (
    <div className={cn("flex flex-col", label && "pt-2.5")} role="group" aria-label={label}>
      {label ? (
        <p className="px-2 pb-1 text-2xs font-medium text-label-secondary">{label}</p>
      ) : null}
      {items.map((item) => (
        <NavRow
          key={item.id}
          item={item}
          active={item.id === activeId}
          badges={badges}
          dots={dots}
        />
      ))}
    </div>
  );
}

function StatusCard({ status }: { readonly status: HarnessSidebarStatus }) {
  const gt = useGT();
  const accounts = status.accounts ?? [];
  if (!status.units && accounts.length === 0 && !status.connectionProblem) return null;
  return (
    <div
      className="mb-1 flex flex-col divide-y divide-border rounded-harness-card border border-border bg-card px-2.5 py-2 text-xs"
      aria-label={gt`Status`}
      role="status"
    >
      {status.connectionProblem || status.units ? (
        <div className="flex flex-col gap-1 pb-1.5 last:pb-0">
          {status.connectionProblem ? (
            <div className="flex items-center gap-1.5 text-destructive">
              <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
              <span className="grow">{status.connectionProblem}</span>
            </div>
          ) : null}
          {status.units ? (
            <div className="flex items-center gap-1.5">
              <span className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE[status.units.tone])} />
              <span className="grow text-label-primary">{status.units.text}</span>
              <Link
                to="/soon/$screen"
                params={{ screen: "units" }}
                className="text-accent-text hover:underline"
              >
                {gt({ context: "verb, opens the units board" })`Open`}
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}
      {accounts.length > 0 ? (
        <div className="flex flex-col gap-1 pt-1.5 first:pt-0">
          <div className="flex items-center text-2xs">
            <T>
              <span className="grow text-label-secondary">Accounts · 5 h window</span>
            </T>
            <span className="text-accent-text">{accounts.length}</span>
          </div>
          {accounts.map((account) => {
            const percent = Math.min(100, Math.max(0, Math.round(account.percent)));
            const warn = percent >= METER_WARNING_PERCENT;
            return (
              <div key={account.name} className="flex items-center gap-2">
                <span className="w-14 shrink-0 truncate text-label-primary">{account.name}</span>
                <span
                  className="flex h-0.75 grow rounded-xs bg-secondary"
                  role="meter"
                  aria-label={account.name}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <span
                    className={cn("h-0.75 rounded-xs", warn ? "bg-warning" : "bg-primary")}
                    style={{ width: `${percent}%` }}
                  />
                </span>
                <span
                  className={cn(
                    "w-7.5 shrink-0 text-right font-mono text-2xs",
                    warn ? "text-warning" : "text-label-secondary",
                  )}
                >
                  {percent}%
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const letters = words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : words[0]!.slice(0, 2);
  return letters.toUpperCase();
}

export function HarnessSidebar({
  badges,
  dots,
  status,
  hostLabel,
  userName,
  titlebarInset = false,
}: HarnessSidebarProps) {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const activeId = resolveActiveHarnessNavId(pathname);
  return (
    <nav
      aria-label={gt`Harness`}
      className="m-2.5 me-0 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto rounded-harness-panel border border-card bg-muted px-2 pt-3 pb-2 text-xs text-label-primary antialiased"
      data-harness-sidebar=""
    >
      {titlebarInset ? <div className="drag-region h-6 shrink-0" /> : null}
      <div className="flex items-center gap-2.5 px-1.5 pb-2.5">
        <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary">
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="size-3.5 text-primary-foreground"
            fill="none"
          >
            <path
              d="M3 4.5L6.5 8L3 11.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path d="M8.5 11.5H13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </div>
        <div className="flex min-w-0 flex-col">
          <p className="text-harness-nav font-semibold">Harness</p>
          {hostLabel ? <p className="truncate text-2xs text-label-secondary">{hostLabel}</p> : null}
        </div>
      </div>
      <NavGroup items={HARNESS_MAIN_NAV} activeId={activeId} badges={badges} dots={dots} />
      <NavGroup
        label={gt`Parts`}
        items={HARNESS_PARTS_NAV}
        activeId={activeId}
        badges={badges}
        dots={dots}
      />
      <NavGroup
        label={gt`Tools`}
        items={HARNESS_TOOLS_NAV}
        activeId={activeId}
        badges={badges}
        dots={dots}
      />
      <div className="min-h-4 grow" />
      {status ? <StatusCard status={status} /> : null}
      <NavGroup items={HARNESS_FOOTER_NAV} activeId={activeId} badges={badges} dots={dots} />
      {userName ? (
        <div className="flex h-6.5 shrink-0 items-center gap-2 px-2 text-harness-nav">
          <span className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-secondary text-harness-avatar font-semibold text-label-secondary">
            {initials(userName)}
          </span>
          <span className="truncate">
            <Var>{userName}</Var>
          </span>
        </div>
      ) : null}
    </nav>
  );
}
