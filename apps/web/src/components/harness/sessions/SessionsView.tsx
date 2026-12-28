import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessSessionAccount } from "@t3tools/contracts/harnessSessions";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTime } from "~/timestampFormat";

import type { ReadyToArchive } from "./sessionsModel";
import type { SessionGroup } from "./sessionsModel";

// Accounts hand new work on at this fill (AccountRouter's move threshold, 98%).
const WARN_FILL = 0.8;

export interface SessionsViewProps {
  readonly groups: ReadonlyArray<SessionGroup>;
  readonly ready: ReadonlyArray<ReadyToArchive>;
  readonly now: number;
  readonly onArchive: (threads: ReadonlyArray<ScopedThreadRef>) => Promise<void>;
}

type Tone = "primary" | "warning" | "destructive" | "muted";

export function sessionStatusTone(status: ThreadListStatus): Tone {
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return "warning";
    case "failed":
    case "limited":
    case "offline":
      return "destructive";
    case "working":
    case "preparing":
      return "primary";
    default:
      return "muted";
  }
}

export const SESSION_TONE_DOT: Record<Tone, string> = {
  primary: "bg-primary",
  warning: "bg-warning",
  destructive: "bg-destructive",
  muted: "bg-label-tertiary",
};
const TEXT: Record<Tone, string> = {
  primary: "text-label-primary",
  warning: "text-warning",
  destructive: "text-destructive",
  muted: "text-label-secondary",
};

export function useSessionStatusLabels(): Record<ThreadListStatus, string> {
  const gt = useGT();
  return {
    connecting: gt`Connecting`,
    reconnecting: gt`Reconnecting`,
    offline: gt`Offline`,
    approval: gt`Waits for your approval`,
    input: gt`Waits for your answer`,
    action: gt`Waits for your answer`,
    request: gt`A guest message waits`,
    preparing: gt`Preparing`,
    working: gt`Working`,
    waiting: gt`Waits on another session`,
    failed: gt`Failed`,
    limited: gt`Hit a usage limit`,
    ready: gt`Idle`,
  };
}

export function SessionsView({ groups, ready, now, onArchive }: SessionsViewProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [view, setView] = useState<"live" | "ready">("live");
  const [archiving, setArchiving] = useState(false);
  const live = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const readyThreads = ready.flatMap((entry) => entry.threads);

  const statusLabel = useSessionStatusLabels();

  const meterNote = (account: HarnessSessionAccount) => {
    const reserved = account.reservedFor === null ? "" : ` · ${account.reservedFor}`;
    if (account.status === "needsSignIn") return gt`needs sign-in` + reserved;
    if (account.fill === null) return gt`no reading yet` + reserved;
    const percent = Math.round(account.fill * 100);
    if (account.status === "dry") return gt`${{ percent }}% · takes no work` + reserved;
    return account.fill >= WARN_FILL
      ? gt`${{ percent }}% · moves work at 98%` + reserved
      : gt`${{ percent }}% · takes new work` + reserved;
  };

  const archive = async () => {
    if (archiving) return;
    setArchiving(true);
    // `.finally`, not try/finally: React Compiler skips components with a `finally` clause.
    await onArchive(readyThreads).finally(() => setArchiving(false));
  };

  return (
    <>
      <div className="flex items-center gap-2.5">
        <div className="flex grow items-baseline gap-2.5">
          <p className="text-lg font-semibold tracking-tight text-label-primary">
            <T>Sessions</T>
          </p>
          <p className="text-xs text-label-secondary">
            <T>by account · units in their own worktree run in parallel</T>
          </p>
        </div>
        <ToggleGroup
          aria-label={gt`Show`}
          value={[view]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "archived") void navigate({ to: "/archived" });
            else if (value === "live" || value === "ready") setView(value);
          }}
        >
          <Toggle value="live">{gt`Live ${{ count: live }}`}</Toggle>
          <Toggle value="ready">{gt`Ready to archive ${{ count: readyThreads.length }}`}</Toggle>
          <Toggle value="archived">
            <T>Archived</T>
          </Toggle>
        </ToggleGroup>
      </div>
      {view === "live" ? (
        groups.length === 0 ? (
          <p className="pt-4 text-xs text-label-secondary">
            <T>No session is running.</T>
          </p>
        ) : (
          groups.map((group) => {
            const fill = group.account.fill ?? 0;
            const warn = fill >= WARN_FILL || group.account.status !== "usable";
            return (
              <section
                key={group.account.id}
                aria-label={group.account.label}
                className="flex flex-col gap-2 pt-4"
                data-harness-session-account={group.account.id}
              >
                <div className="flex items-center gap-2.5">
                  <p className="text-harness-nav font-semibold text-label-primary">
                    {group.account.label}
                  </p>
                  <div className="flex h-0.75 w-18 shrink-0 rounded-xs bg-secondary">
                    <div
                      className={cn("h-0.75 rounded-xs", warn ? "bg-warning" : "bg-primary")}
                      style={{ width: `${Math.round(fill * 100)}%` }}
                    />
                  </div>
                  <p
                    className={cn(
                      "font-mono text-2xs",
                      warn ? "text-warning" : "text-label-secondary",
                    )}
                  >
                    {meterNote(group.account)}
                  </p>
                </div>
                <div className="flex flex-col rounded-harness-card border border-border px-3">
                  {group.rows.map((row) => {
                    const tone = sessionStatusTone(row.status);
                    return (
                      <div
                        key={row.key}
                        className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border last:border-b-0"
                        data-harness-session-row={row.key}
                      >
                        <span className="flex w-2 shrink-0">
                          <span
                            className={cn("size-2 shrink-0 rounded-sm", SESSION_TONE_DOT[tone])}
                          />
                        </span>
                        <p className="min-w-0 grow truncate text-harness-nav text-label-primary">
                          {row.ticket ? (
                            <span className="font-mono text-xs font-medium text-accent-text">
                              {`${row.ticket} `}
                            </span>
                          ) : null}
                          {row.title}
                        </p>
                        <span className="flex w-18 shrink-0">
                          {row.unit ? (
                            <span className="rounded-md bg-accent-subtle px-1.5 text-2xs font-medium text-accent-text">
                              <T>Unit</T>
                            </span>
                          ) : null}
                        </span>
                        <p className={cn("w-57.5 shrink-0 truncate text-xs", TEXT[tone])}>
                          {statusLabel[row.status]}
                        </p>
                        <p className="w-16 shrink-0 text-right text-xs text-label-secondary">
                          {formatRelativeTime(row.since, now, m)?.value ?? ""}
                        </p>
                        <Link
                          to="/$environmentId/$threadId"
                          params={buildThreadRouteParams(row.thread)}
                          className="w-12 shrink-0 text-right text-xs font-medium text-accent-text hover:underline"
                        >
                          <T>Open</T>
                        </Link>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })
        )
      ) : null}
      <section aria-label={gt`Ready to archive`} className="flex flex-col gap-2 pt-4">
        <div className="flex items-center gap-2">
          <p className="text-harness-nav font-semibold text-label-primary">
            <T>Ready to archive</T>
          </p>
          <p className="grow text-xs text-label-secondary">
            <T>merged, idle, branch kept</T>
          </p>
          {readyThreads.length > 0 ? (
            <Button size="xs" variant="outline" disabled={archiving} onClick={() => void archive()}>
              {gt`Archive ${{ count: readyThreads.length }}`}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {ready.map((entry) => (
            <div
              key={entry.label}
              className="flex h-7 items-center gap-2 rounded-harness-row border border-border px-2.5"
            >
              <span className="flex size-3.5 shrink-0 items-center justify-center rounded-full bg-success">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 8 8"
                  className="size-2 text-card"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M1.5 4L3.2 5.7L6.5 2.3" />
                </svg>
              </span>
              <p className="font-mono text-xs text-label-primary">{entry.label}</p>
            </div>
          ))}
          <div className="flex h-7 items-center rounded-harness-row bg-secondary px-2.5">
            <p className="text-xs text-label-secondary">
              <T>Kept: coordinators, anything working or waiting on you</T>
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
