import {
  rowCopy,
  type StatusRow,
  type StatusState,
} from "@t3tools/client-runtime/harness/status-list";
import { isLiveBroken } from "@t3tools/client-runtime/harness/step-copy";
import { textDirection } from "@t3tools/shared/textDirection";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";

const DOT: Record<StatusState, string> = {
  needsYou: "bg-warning",
  failed: "bg-destructive",
  parked: "bg-warning",
  stopped: "bg-warning",
  working: "bg-primary",
  lost: "bg-label-tertiary",
  done: "bg-success",
  merged: "bg-label-tertiary",
};
const WORD: Partial<Record<StatusState, string>> = {
  needsYou: "font-semibold text-warning",
  failed: "font-medium text-destructive",
  done: "font-medium text-success",
};
const STATE = "min-w-26 shrink-0 text-right text-xs whitespace-nowrap";

/** What each session does, how far it is and where it stands. A click opens it for reading. */
export function StatusRows({
  rows,
  wide = false,
  onNeedsYou,
}: {
  /** `computer`: where the chat runs, when there are several. It is never cut. */
  readonly rows: ReadonlyArray<StatusRow & { readonly computer?: string | undefined }>;
  /** Whole chats have longer names than the parts of a ticket. */
  readonly wide?: boolean;
  /** Leads to where the owner answers. */
  readonly onNeedsYou: (row: StatusRow) => void;
}) {
  const m = useMessages();
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return (
    <ul className="flex flex-col">
      {rows.map((row) => {
        const { computer, name } = row;
        const copy = rowCopy(
          computer === undefined ? row : { ...row, name: `${name} · ${computer}` },
          now,
          m,
        );
        const asks = row.state === "needsYou";
        const broken = typeof row.now !== "string" && isLiveBroken(row.now);
        return (
          <li
            key={row.key}
            className="flex h-7.5 shrink-0 items-center gap-3"
            data-harness-status-row={row.state}
          >
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(row.threadRef)}
              aria-label={copy.spoken}
              title={copy.now || undefined}
              className="group flex h-full min-w-0 grow items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span
                className={cn("size-2 shrink-0 rounded-sm", broken ? DOT.failed : DOT[row.state])}
              />
              <span
                className={cn(
                  "flex min-w-16 gap-1 text-harness-nav text-label-primary",
                  wide ? "w-80 xl:w-1/2" : "w-34",
                )}
              >
                <span
                  dir={textDirection(name)}
                  className="min-w-0 truncate font-medium group-hover:underline"
                >
                  {name}
                </span>
                {computer === undefined ? null : (
                  <span className="shrink-0 text-label-secondary">{`· ${computer}`}</span>
                )}
              </span>
              <span
                dir="auto"
                className={cn(
                  "min-w-20 flex-1 truncate text-harness-nav",
                  broken
                    ? "text-destructive"
                    : asks
                      ? "text-label-primary"
                      : "text-label-secondary",
                )}
              >
                {copy.now}
              </span>
              <span className="min-w-14 shrink-0 text-right text-xs whitespace-nowrap text-label-secondary">
                {copy.tasks}
              </span>
              {asks ? null : (
                <span className={cn(STATE, WORD[row.state] ?? "text-label-secondary")}>
                  {copy.state}
                </span>
              )}
            </Link>
            {asks ? (
              <button
                type="button"
                aria-label={`${copy.state}: ${copy.name}`}
                className={cn(
                  STATE,
                  broken ? WORD.failed : WORD.needsYou,
                  "h-full cursor-pointer rounded-md outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                )}
                onClick={() => onNeedsYou(row)}
              >
                {copy.state}
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
