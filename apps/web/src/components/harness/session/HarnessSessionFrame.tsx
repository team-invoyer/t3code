import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T } from "gt-react";
import { use, useState, type ReactNode } from "react";

import { BackgroundThreadContext, HiddenThreadContext } from "~/components/chat/backgroundThread";
import { cn } from "~/lib/utils";

import { TicketRail } from "../ticket/TicketRail";
import "./harnessSession.css";
import { SessionHeader, type SessionTab } from "./SessionHeader";
import { SessionTestingRun } from "./SessionTestingRun";
import { ShippingBar } from "./ShippingBar";
import {
  deliveryStage,
  useHarnessSession,
  useSessionMerge,
  useSessionTestingRun,
  useSessionTicket,
  type HarnessSessionInfo,
  type MergeOutcome,
  type SessionTicket,
} from "./sessionData";
import type { TestingRun } from "./testingRun";

/**
 * Paper G4: Harness chrome around T3's thread view. `children` (the ChatView) keeps one tree
 * position whether or not the thread is a Harness session, so it never remounts.
 */
export function HarnessSessionFrame({
  threadRef,
  children,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly children: ReactNode;
}) {
  const session = useHarnessSession(threadRef);
  const ticket = useSessionTicket(session);
  const testingRun = useSessionTestingRun(threadRef, session);
  const merge = useSessionMerge(threadRef, session);
  return (
    <HarnessSessionView
      viewKey={threadRef === null ? null : scopedThreadKey(threadRef)}
      session={session}
      ticket={ticket}
      testingRun={testingRun}
      merge={merge}
    >
      {children}
    </HarnessSessionView>
  );
}

export function HarnessSessionView({
  viewKey: key,
  session,
  ticket,
  testingRun,
  merge,
  children,
}: {
  readonly viewKey: string | null;
  readonly session: HarnessSessionInfo | null;
  readonly ticket: SessionTicket;
  readonly testingRun: TestingRun | null;
  readonly merge: (() => Promise<MergeOutcome>) | null;
  readonly children: ReactNode;
}) {
  const detail = ticket.ticket;
  const [view, setView] = useState<{ key: string | null; tab: SessionTab; rail: boolean }>({
    key,
    tab: "chat",
    rail: true,
  });
  const current = view.key === key ? view : { key, tab: "chat" as const, rail: true };
  const tab = session ? current.tab : "chat";
  // The chat stays mounted under another tab, so its keys must not answer or send unseen.
  const chatHidden = tab !== "chat";
  const background = use(BackgroundThreadContext) || chatHidden;
  const hidden = use(HiddenThreadContext) || chatHidden;
  const railShown = session !== null && current.rail && tab !== "smoke";

  return (
    <div
      data-harness-session={session ? "" : undefined}
      data-harness-session-tab={session ? tab : undefined}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", session && "gap-2.5 p-2.5")}
    >
      {session ? (
        <SessionHeader
          session={session}
          stage={detail === null ? null : deliveryStage(detail.stage)}
          tab={tab}
          onTabChange={(next) => setView({ ...current, tab: next })}
          railOpen={current.rail}
          onToggleRail={() => setView({ ...current, rail: !current.rail })}
        />
      ) : null}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1",
          session && "overflow-hidden rounded-xl bg-card",
        )}
      >
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", chatHidden && "hidden")}>
          {session?.pullRequest && detail !== null ? (
            <ShippingBar stage={detail.stage} pullRequest={session.pullRequest} merge={merge} />
          ) : null}
          <BackgroundThreadContext value={background}>
            <HiddenThreadContext value={hidden}>{children}</HiddenThreadContext>
          </BackgroundThreadContext>
        </div>
        {session && tab === "smoke" && testingRun !== null ? (
          <SessionTestingRun run={testingRun} />
        ) : null}
        {session && tab === "smoke" && testingRun === null ? (
          <p className="m-auto text-xs text-label-secondary">
            <T>No testing run for this session yet.</T>
          </p>
        ) : null}
        {session && tab === "interview" ? (
          <p className="m-auto text-xs text-label-secondary" data-harness-interview="">
            <T>The interview view arrives in a later update. Questions still show in Chat.</T>
          </p>
        ) : null}
        {railShown ? (
          detail === null || ticket.onPost === null ? (
            <aside className="flex w-80 shrink-0 flex-col border-l border-border p-4 text-xs">
              {ticket.ticketError === null ? (
                <T>
                  <p className="text-label-secondary">Loading the ticket…</p>
                </T>
              ) : (
                <p className="text-destructive" role="alert">
                  {ticket.ticketError}
                </p>
              )}
            </aside>
          ) : (
            <TicketRail
              ticket={detail}
              comments={ticket.comments}
              commentsError={ticket.commentsError}
              onPost={ticket.onPost}
              waiting={detail.handoff.parked.length > 0}
            />
          )
        ) : null}
      </div>
    </div>
  );
}
