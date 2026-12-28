import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useSearch } from "@tanstack/react-router";
import { T } from "gt-react";
import { use, useState, type ReactNode } from "react";

import { BackgroundThreadContext, HiddenThreadContext } from "~/components/chat/backgroundThread";
import { cn } from "~/lib/utils";

import { useChatStep } from "../steps/nextSteps";
import { TicketRail } from "../ticket/TicketRail";
import "./harnessSession.css";
import { SessionHeader, type SessionTab } from "./SessionHeader";
import { SessionQuestionsTab, type SessionQuestionsTabId } from "./SessionQuestionsTab";
import { ShippingBar } from "./ShippingBar";
import {
  deliveryStage,
  useAnswerBox,
  useHarnessSession,
  useThreadMerge,
  useSessionTicket,
  type HarnessSessionInfo,
  type SessionTicket,
  type ThreadMerge,
} from "./sessionData";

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
  const background = use(BackgroundThreadContext);
  const hidden = use(HiddenThreadContext);
  const ticket = useSessionTicket(threadRef, session, !background && !hidden);
  const answerBox = useAnswerBox(threadRef, session);
  const step = useChatStep(session === null ? null : threadRef)?.step;
  const merge = useThreadMerge(session === null ? null : threadRef);
  const startTab = useSearch({ strict: false, select: (search) => search.sessionTab });
  return (
    <HarnessSessionView
      viewKey={threadRef === null ? null : scopedThreadKey(threadRef)}
      session={session}
      ticket={ticket}
      answerBox={answerBox}
      startTab={startTab}
      renderQuestions={(tab) =>
        threadRef === null ? null : <SessionQuestionsTab threadRef={threadRef} tab={tab} />
      }
      merge={step?.kind === "ask" && step.canMerge ? merge : null}
    >
      {children}
    </HarnessSessionView>
  );
}

export function HarnessSessionView({
  viewKey: key,
  session,
  ticket,
  answerBox,
  startTab,
  renderQuestions,
  merge,
  children,
}: {
  readonly viewKey: string | null;
  readonly session: HarnessSessionInfo | null;
  readonly ticket: SessionTicket;
  /** The composer holds an open question, so Interview keeps it on screen. */
  readonly answerBox: boolean;
  /** The tab a link opened the session on; it applies once. */
  readonly startTab: SessionTab | undefined;
  readonly renderQuestions: (tab: SessionQuestionsTabId) => ReactNode;
  readonly merge: ThreadMerge | null;
  readonly children: ReactNode;
}) {
  const detail = ticket.ticket;
  const opened = { key, startTab, tab: startTab ?? ("chat" as SessionTab), rail: true };
  const [view, setView] = useState(opened);
  const current =
    view.key === key && (startTab === undefined || startTab === view.startTab) ? view : opened;
  const tab = session ? current.tab : "chat";
  // The chat stays mounted under another tab, so its keys must not answer or send unseen.
  const chatHidden = tab === "smoke" || (tab === "interview" && !answerBox);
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
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className={tab === "chat" ? "contents" : "hidden"}>
            {session?.pullRequest && detail !== null ? (
              <ShippingBar
                key={`${key} ${session.pullRequest.number}`}
                stage={detail.stage}
                pullRequest={session.pullRequest}
                merge={merge}
              />
            ) : null}
          </div>
          {tab === "chat" ? null : renderQuestions(tab)}
          <div
            className={cn(
              "flex min-w-0 flex-col",
              tab === "interview"
                ? "max-h-[70%] shrink-0 overflow-y-auto border-t border-border"
                : "min-h-0 flex-1",
              chatHidden && "hidden",
            )}
            data-harness-session-chat=""
          >
            <BackgroundThreadContext value={background}>
              <HiddenThreadContext value={hidden}>{children}</HiddenThreadContext>
            </BackgroundThreadContext>
          </div>
        </div>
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
