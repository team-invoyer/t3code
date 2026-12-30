import { isLiveBroken, stepCopy } from "@t3tools/client-runtime/harness/step-copy";
import { testRow } from "@t3tools/client-runtime/harness/test-card";
import type {
  SidebarCoordinator,
  SidebarSession,
} from "@t3tools/client-runtime/harness/ticket-groups";
import { Link, useLocation } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";

import {
  SESSION_TONE_DOT,
  sessionStatusTone,
  useSessionStatusLabels,
} from "../sessions/SessionsView";
import { useTestOfTicket } from "../tests/testsData";
import { keepInSight, stayInSight } from "../keepInSight";
import { useMoreBelow } from "../useMoreBelow";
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
  /** Open coordinators with their sub-sessions; the section is left out when there are none. */
  readonly sessions?: ReadonlyArray<SidebarCoordinator>;
  /** Second brand line, e.g. "alex · Mac A". */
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

export function HarnessDot({ tone }: { readonly tone: HarnessTone }) {
  return <span className={cn("size-2 shrink-0 rounded-full", DOT_TONE[tone])} />;
}

const PART_TONE: Record<NonNullable<HarnessNavItem["partTone"]>, string> = {
  info: "bg-info",
  primary: "bg-primary",
  success: "bg-success",
  destructive: "bg-destructive",
};

const METER_WARNING_PERCENT = 80;

const ROW =
  "flex h-6.5 shrink-0 items-center gap-2 rounded-harness-row px-2 text-harness-nav outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const ROW_ACTIVE = "bg-accent-subtle font-medium text-accent-text";
const ROW_IDLE = "text-label-primary hover:bg-secondary";

function WaitingCount({ count }: { readonly count: number }) {
  return (
    <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-lg bg-primary px-1.25 text-2xs font-semibold text-card">
      {count}
    </span>
  );
}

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
          <WaitingCount count={count} />
        ) : (
          <span className="text-2xs text-label-secondary">{count}</span>
        )
      ) : null}
      {dot ? <HarnessDot tone={dot} /> : null}
    </>
  );
  const className = cn(ROW, active ? ROW_ACTIVE : ROW_IDLE);
  const ariaCurrent = active ? ("page" as const) : undefined;
  return (
    <Link
      ref={active ? stayInSight : undefined}
      to={item.target.to}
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

function SessionRow({
  session,
  ticketCode = null,
  nested = false,
  hiddenWaiting = 0,
}: {
  readonly session: SidebarSession;
  readonly ticketCode?: string | null;
  readonly nested?: boolean;
  /** Folded sub-sessions that wait on the owner. */
  readonly hiddenWaiting?: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const state = useSessionStatusLabels()[session.state];
  const { chat, waiting } = session;
  const copy = chat === null || chat.asideUntil !== null ? null : stepCopy(chat.step, m);
  const step = chat?.step;
  const broken = step !== undefined && isLiveBroken(step);
  /** What it rests for: another computer, checks that run, or the owner's own "not live yet". */
  const isAway =
    step?.kind === "none" &&
    (step.waitsFor !== undefined ||
      step.waitsForChecks !== undefined ||
      step.parked === true ||
      step.commandsWait === true);
  const working =
    step !== undefined && (["working", "held", "units"].includes(step.kind) || isAway);
  const at = useTestOfTicket(session.threadRef.environmentId, working ? ticketCode : null);
  const test = at === null ? null : testRow(at.test, m);
  const { environmentId, threadId } = session.threadRef;
  const isOpen = useLocation({
    select: ({ pathname }) => pathname === `/${environmentId}/${threadId}`,
  });
  // A sub-session's name is all that tells it apart, so only its own wait replaces it.
  const text = broken
    ? gt`Live check failed`
    : copy !== null && (waiting || (working && !nested))
      ? // "Fixing, try 1 of 3" says more than that the chat works.
        test?.group === "tested" && !isAway
        ? test.state.text
        : copy.short
      : session.title;
  const name = [
    [ticketCode, session.title].filter(Boolean).join(" "),
    copy === null || (step?.kind === "none" && !isAway && !broken) ? state : copy.title,
    ...(waiting ? [gt`waits on you`] : []),
    ...(hiddenWaiting > 0 ? [gt`${{ count: hiddenWaiting }} waiting on you in sub-sessions`] : []),
  ].join(" · ");
  return (
    <Link
      ref={isOpen ? keepInSight : undefined}
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(session.threadRef)}
      aria-label={name}
      title={name}
      className={cn(ROW, "min-w-0 shrink grow", nested && "ps-6")}
      activeProps={{ className: ROW_ACTIVE }}
      inactiveProps={{ className: ROW_IDLE }}
      data-harness-sidebar-session={session.threadRef.threadId}
    >
      <span className="flex w-4 shrink-0 justify-center">
        <span
          className={cn(
            "size-2 rounded-sm",
            broken
              ? "bg-destructive"
              : waiting
                ? "bg-warning"
                : // On hold it goes on by itself: nothing failed.
                  SESSION_TONE_DOT[
                    chat?.step.kind === "held" ? "muted" : sessionStatusTone(session.state)
                  ],
          )}
        />
      </span>
      {ticketCode ? (
        <span className="w-18 shrink-0 truncate font-mono text-2xs font-medium text-accent-text">
          {ticketCode}
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-0 grow truncate text-xs",
          broken
            ? "font-medium text-destructive"
            : waiting
              ? "font-medium text-label-primary"
              : "text-label-secondary",
        )}
      >
        {text}
      </span>
      {hiddenWaiting > 0 ? <WaitingCount count={hiddenWaiting} /> : null}
    </Link>
  );
}

/** Whether a sub-session is over or at rest: nothing of it waits, works or went wrong. */
const isAtRest = ({ state, waiting }: SidebarSession) => !waiting && state === "ready";

/** All sub-sessions or none, as the owner chose; until then the open one and those not at rest. */
const shownChildren = (
  { children }: SidebarCoordinator,
  choice: boolean | undefined,
  openId: string | undefined,
) =>
  choice === undefined
    ? children.filter((child) => !isAtRest(child) || child.threadRef.threadId === openId)
    : choice
      ? children
      : [];

function CoordinatorRows({
  coordinator,
  shown,
  onToggle,
}: {
  readonly coordinator: SidebarCoordinator;
  readonly shown: ReadonlyArray<SidebarSession>;
  /** Shows all sub-sessions, or none of them. */
  readonly onToggle: (all: boolean) => void;
}) {
  const gt = useGT();
  const { children, ticketCode } = coordinator;
  const all = shown.length === children.length;
  const hiddenWaiting = children.filter((child) => child.waiting && !shown.includes(child)).length;
  const name = ticketCode ?? coordinator.title;
  return (
    <li className="flex flex-col">
      <div className="flex items-center">
        <SessionRow session={coordinator} ticketCode={ticketCode} hiddenWaiting={hiddenWaiting} />
        {children.length > 0 ? (
          <Button
            size="icon-tiny"
            variant="ghost"
            aria-expanded={all}
            aria-label={gt`Sub-sessions of ${{ name }}`}
            onClick={() => onToggle(!all)}
          >
            <ChevronRightIcon className={cn(all && "rotate-90")} />
          </Button>
        ) : null}
      </div>
      {shown.length > 0 ? (
        <ul className="flex flex-col">
          {shown.map((child) => (
            <li key={child.threadRef.threadId} className="flex">
              <SessionRow session={child} nested />
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** As many rows of the session list stay in a low window before the whole menu scrolls. */
const SESSION_ROWS_KEPT = 8;
const ROW_REM = 1.625;

const keyOfCoordinator = ({ ticketCode, threadRef }: SidebarCoordinator) =>
  ticketCode ?? threadRef.threadId;

function SessionGroup({ sessions }: { readonly sessions: ReadonlyArray<SidebarCoordinator> }) {
  const gt = useGT();
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const { more, watch, goOn } = useMoreBelow();
  const openId = useLocation({ select: ({ pathname }) => pathname.split("/")[2] });
  if (sessions.length === 0) return null;
  const groups = sessions.map((coordinator) => {
    const key = keyOfCoordinator(coordinator);
    return { key, coordinator, shown: shownChildren(coordinator, choices.get(key), openId) };
  });
  const rows = groups.flatMap(({ coordinator, shown }) => [coordinator, ...shown]);
  // Who waits stands first, so down to the last of them the list never scrolls.
  const kept = Math.max(
    Math.min(rows.length, SESSION_ROWS_KEPT),
    rows.findLastIndex((session) => session.waiting) + 1,
  );
  const label = gt`Open sessions`;
  const waiting = sessions.reduce(
    (sum, { waiting: own, children }) =>
      sum + Number(own) + children.filter((child) => child.waiting).length,
    0,
  );
  return (
    // Its parts are the menu's own flex items, so the list alone gives way when height is short.
    <div className="contents" role="group" aria-label={label}>
      <p className="flex shrink-0 gap-2 px-2 pt-2.5 text-2xs font-medium text-label-secondary">
        <span className="grow">{label}</span>
        {waiting === 0 ? null : (
          <span className="text-warning">
            {gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} waits on you`, other: part`${{ count: waiting }} wait on you` })}`}
          </span>
        )}
      </p>
      <ul
        ref={watch}
        className="flex flex-col overflow-y-auto"
        style={{ minHeight: `${kept * ROW_REM}rem` }}
        data-harness-sidebar-sessions=""
      >
        {groups.map(({ key, coordinator, shown }) => (
          <CoordinatorRows
            key={key}
            coordinator={coordinator}
            shown={shown}
            onToggle={(all) => setChoices((current) => new Map(current).set(key, all))}
          />
        ))}
      </ul>
      {more ? (
        <button
          type="button"
          className="flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-harness-row ps-8 pe-2 text-2xs text-label-secondary outline-none hover:text-label-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={goOn}
        >
          <T>More below</T>
          <ChevronDownIcon aria-hidden className="size-3" />
        </button>
      ) : null}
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
              <Link to="/units" className="text-accent-text hover:underline">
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
  sessions = [],
  hostLabel,
  userName,
  titlebarInset = false,
}: HarnessSidebarProps) {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const activeId = resolveActiveHarnessNavId(pathname);
  return (
    <>
      <div className={cn("h-2.5 shrink-0", isElectron && "drag-region")} />
      <nav
        aria-label={gt`Resolver`}
        className="ms-2.5 mb-2.5 flex min-h-0 flex-1 flex-col gap-1 rounded-harness-panel border border-card bg-muted px-2 pt-3 pb-2 text-xs text-label-primary antialiased"
        data-harness-sidebar=""
      >
        <div
          className={cn(
            "-mx-2 -mt-3 flex shrink-0 flex-col px-3.5 pt-3 pb-2.5",
            titlebarInset && "pt-10",
            isElectron && "drag-region",
          )}
          data-harness-sidebar-title=""
        >
          <p className="text-harness-nav font-semibold">Resolver</p>
          {hostLabel ? <p className="truncate text-2xs text-label-secondary">{hostLabel}</p> : null}
        </div>
        <ScrollArea className="-mx-2 h-auto w-auto flex-1" scrollFade focusRing={false}>
          <div className="flex h-full flex-col gap-1 px-2">
            <NavGroup items={HARNESS_MAIN_NAV} activeId={activeId} badges={badges} dots={dots} />
            <SessionGroup sessions={sessions} />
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
          </div>
        </ScrollArea>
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
    </>
  );
}
