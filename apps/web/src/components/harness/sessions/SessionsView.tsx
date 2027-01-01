import { useAtomValue } from "@effect/atom-react";
import type { StepsAnswer } from "@t3tools/client-runtime/harness/next-steps";
import {
  rowCopy,
  shownRows,
  statesSentence,
  ticketLine,
  type TicketStatus,
} from "@t3tools/client-runtime/harness/status-list";
import {
  answerNote,
  isLiveBroken,
  waitingHeading,
} from "@t3tools/client-runtime/harness/step-copy";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessReadyToArchive } from "@t3tools/contracts/harnessSessions";
import { textDirection } from "@t3tools/shared/textDirection";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useRef, useState } from "react";

import { Button, InlineButton } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import { useComputers } from "../computers";
import { StatusRows } from "../status/StatusRows";
import { lastSeenAtom } from "../status/statusData";
import type { SessionsOverview, TicketSessions } from "./sessionsModel";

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

type Archive = (environmentId: EnvironmentId, ready: HarnessReadyToArchive) => Promise<void>;

function useTicketLine(list: TicketStatus): string {
  const m = useMessages();
  const { environmentId } = list.chat;
  const computers = useComputers();
  const here = useAtomValue(primaryEnvironmentIdAtom);
  const lastSeen = useAtomValue(lastSeenAtom(environmentId));
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const computer =
    environmentId === here || computers.length < 2
      ? undefined
      : computers.find((one) => one.environmentId === environmentId);
  return ticketLine(
    list,
    {
      computer: computer?.name ?? null,
      lastSeen:
        lastSeen === null
          ? null
          : formatDayAwareTimestamp(lastSeen, timestampFormat, undefined, undefined, m),
    },
    m,
  );
}

function ArchiveButton({
  environmentId,
  ready,
  onArchive,
}: {
  readonly environmentId: EnvironmentId;
  readonly ready: HarnessReadyToArchive;
  readonly onArchive: Archive;
}) {
  const gt = useGT();
  const [archiving, setArchiving] = useState(false);
  // Two clicks can arrive before the button is drawn disabled.
  const inFlight = useRef(false);
  const count = ready.threadIds.length;
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={archiving}
      title={ready.units.join(", ")}
      onClick={() => {
        if (inFlight.current) return;
        inFlight.current = true;
        setArchiving(true);
        void onArchive(environmentId, ready).finally(() => {
          inFlight.current = false;
          setArchiving(false);
        });
      }}
    >
      {gt`Archive ${{ count }} merged`}
    </Button>
  );
}

function TicketHead({
  code,
  title,
  children,
}: {
  readonly code: string | null;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-border pb-2">
      {code === null ? null : (
        <p className="shrink-0 font-mono text-harness-nav font-medium text-accent-text">{code}</p>
      )}
      {title === "" ? null : (
        <h2
          dir={textDirection(title)}
          className="max-w-1/2 truncate text-sm font-semibold text-label-primary"
        >
          {title}
        </h2>
      )}
      {children}
    </div>
  );
}

function TicketSection({
  entry: { list, accounts, ready },
  onArchive,
}: {
  readonly entry: TicketSessions;
  readonly onArchive: Archive;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [mergedShown, setMergedShown] = useState(false);
  const line = useTicketLine(list);
  const params = buildThreadRouteParams(list.chat);
  const openChat = () => void navigate({ to: "/$environmentId/$threadId", params });
  const { rows, merged } = shownRows(list.rows, { all: true, merged: mergedShown });
  const { own } = list;
  const asks = own?.state === "needsYou" ? rowCopy(own, 0, m).now : null;
  const done = own?.state === "done" ? rowCopy(own, 0, m).now : null;
  const broken = own !== null && typeof own.now !== "string" && isLiveBroken(own.now);
  return (
    <section
      aria-label={[list.code, list.title].filter(Boolean).join(" ")}
      data-harness-status-ticket={list.code ?? list.chat.threadId}
      className={cn("flex flex-col", list.lost && "opacity-60")}
    >
      <TicketHead code={list.code} title={list.title}>
        <p className="min-w-0 grow basis-60 text-xs text-label-secondary">
          {asks === null ? null : (
            <span className={cn("font-semibold", broken ? "text-destructive" : "text-warning")}>
              {[gt`Needs you: ${{ step: asks }}`, line && " · "]}
            </span>
          )}
          {done === null ? null : (
            <span className={broken ? "text-destructive" : "text-success"}>
              {[done, line && " · "]}
            </span>
          )}
          {line}
        </p>
        <div className="ms-auto flex shrink-0 items-center gap-2.5">
          {accounts.length === 0 ? null : (
            <p className="shrink-0 text-xs text-label-tertiary">{accounts.join(", ")}</p>
          )}
          {ready === null ? null : (
            <ArchiveButton
              environmentId={list.chat.environmentId}
              ready={ready}
              onArchive={onArchive}
            />
          )}
          <Link
            to="/$environmentId/$threadId"
            params={params}
            className="shrink-0 rounded-md text-xs font-medium text-accent-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <T>Open chat</T>
          </Link>
        </div>
      </TicketHead>
      <div className="flex flex-col pt-1.5">
        <StatusRows rows={rows} onNeedsYou={openChat} />
        {merged === 0 ? null : (
          <div className="flex pt-1 ps-5 text-xs">
            <InlineButton aria-expanded={mergedShown} onClick={() => setMergedShown(!mergedShown)}>
              {gt`${{ count: merged }} merged`}
            </InlineButton>
          </div>
        )}
      </div>
    </section>
  );
}

/** Chats without a ticket or without sub-sessions, each with its own step. */
function OtherChats({ entries }: { readonly entries: ReadonlyArray<TicketSessions> }) {
  const computers = useComputers();
  const navigate = useNavigate();
  const rows = entries.flatMap(({ list: { own, code, chat } }) => {
    if (own === null) return [];
    const computer =
      computers.length < 2
        ? undefined
        : computers.find(({ environmentId }) => environmentId === chat.environmentId)?.name;
    return [{ ...own, name: [code, own.name].filter(Boolean).join(" "), computer }];
  });
  return (
    <StatusRows
      rows={rows}
      wide
      onNeedsYou={({ threadRef }) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        })
      }
    />
  );
}

/** What all sessions do, by ticket and over all computers. */
export function SessionsView({
  overview: { tickets, others, left, counted },
  answer,
  away,
  onArchive,
}: {
  readonly overview: SessionsOverview;
  readonly answer: StepsAnswer;
  /** The computers that are off: chats of theirs may be missing here. */
  readonly away: ReadonlyArray<string>;
  readonly onArchive: Archive;
}) {
  const m = useMessages();
  const alone = others.filter(({ list }) => list.rows.length === 0);
  return (
    <>
      <div className="flex flex-col gap-0.5">
        <p className="text-xl leading-6.5 font-semibold tracking-tight text-label-primary">
          {counted.length === 0 && answer !== "told" && answer !== "partial"
            ? waitingHeading(0, answer, m)
            : statesSentence(counted, m)}
        </p>
        {away.length === 0 ? null : (
          <p className="text-xs text-label-secondary">{answerNote("told", 0, away, m)}</p>
        )}
      </div>
      {tickets.map((entry) => (
        <TicketSection key={entry.list.key} entry={entry} onArchive={onArchive} />
      ))}
      {left.map(({ environmentId, ready }) => (
        <section key={`${environmentId} ${ready.ticket}`} aria-label={ready.ticket}>
          <TicketHead code={ready.ticket} title="">
            <p className="min-w-0 grow text-xs text-label-secondary">{ready.units.join(", ")}</p>
            <ArchiveButton environmentId={environmentId} ready={ready} onArchive={onArchive} />
          </TicketHead>
        </section>
      ))}
      {others.length === 0 ? null : (
        <div className="flex flex-col gap-4">
          <h2 className="text-sm font-semibold text-label-primary">
            <T>Other chats</T>
          </h2>
          {alone.length === 0 ? null : <OtherChats entries={alone} />}
          {others
            .filter(({ list }) => list.rows.length > 0)
            .map((entry) => (
              <TicketSection key={entry.list.key} entry={entry} onArchive={onArchive} />
            ))}
        </div>
      )}
    </>
  );
}
