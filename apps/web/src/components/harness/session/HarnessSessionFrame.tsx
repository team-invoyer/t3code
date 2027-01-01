import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T } from "gt-react";
import { use, useState, type ReactNode } from "react";

import { BackgroundThreadContext, HiddenThreadContext } from "~/components/chat/backgroundThread";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import {
  PREVIEW_PANEL_MIN_WIDTH,
  SIBLING_COLUMN_MIN_WIDTH,
} from "~/hooks/usePreviewPanelInlineSize";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";

import { useChatStep } from "../steps/nextSteps";
import { ticketAlert } from "../ticket/StatusDot";
import { TicketRail } from "../ticket/TicketRail";
import { ArchiveChatButton } from "./ArchiveChatButton";
import "./harnessSession.css";
import { SessionHeader, type SessionTab } from "./SessionHeader";
import { SessionQuestionsTab, type SessionQuestionsTabId } from "./SessionQuestionsTab";
import { ShippingBar } from "./ShippingBar";
import {
  deliveryStage,
  useAnswerBox,
  useHarnessSession,
  useSessionPanel,
  useTestState,
  useThreadMerge,
  useSessionTicket,
  type HarnessSessionInfo,
  type SessionPanel,
  type SessionTest,
  type SessionTicket,
  type ThreadMerge,
} from "./sessionData";

export const TICKET_RAIL_KEY = "t3code:ticket-rail-open";

/** What the chat, T3's right panel and the rail need at least to stand side by side. */
const ROOM_FOR_PANEL_AND_RAIL = SIBLING_COLUMN_MIN_WIDTH + PREVIEW_PANEL_MIN_WIDTH + 320;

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
  const test = useTestState(session);
  const panel = useSessionPanel(session === null ? null : threadRef);
  const navigate = useNavigate();
  const startTab = useSearch({ strict: false, select: (search) => search.sessionTab });
  return (
    <HarnessSessionView
      viewKey={threadRef === null ? null : scopedThreadKey(threadRef)}
      session={session}
      ticket={ticket}
      answerBox={answerBox}
      startTab={startTab}
      renderQuestions={(tab, showChat) =>
        threadRef === null ? null : (
          <SessionQuestionsTab
            threadRef={threadRef}
            ticket={session?.ticketCode ?? null}
            tab={tab}
            showChat={(chat) =>
              scopedThreadKey(chat) === scopedThreadKey(threadRef)
                ? showChat()
                : void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(chat),
                  })
            }
          />
        )
      }
      merge={step?.kind === "ask" && step.canMerge ? merge : null}
      test={test}
      isDone={step?.kind === "done"}
      panel={panel}
      archive={threadRef === null ? null : <ArchiveChatButton threadRef={threadRef} icon />}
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
  test,
  isDone = false,
  panel,
  archive,
  children,
}: {
  readonly viewKey: string | null;
  readonly session: HarnessSessionInfo | null;
  readonly ticket: SessionTicket;
  /** The composer holds an open question, so Interview keeps it on screen. */
  readonly answerBox: boolean;
  /** The tab a link opened the session on; it applies once. */
  readonly startTab: SessionTab | undefined;
  readonly renderQuestions: (tab: SessionQuestionsTabId, showChat: () => void) => ReactNode;
  readonly merge: ThreadMerge | null;
  readonly test: SessionTest;
  /** The chat's next step says that all of it is live. */
  readonly isDone?: boolean;
  readonly panel: SessionPanel;
  readonly archive?: ReactNode;
  readonly children: ReactNode;
}) {
  const detail = ticket.ticket;
  const gatesShown = session?.pullRequest != null && detail !== null;
  // "Live" said of an earlier pull request, or of a merge whose commands wait, is not live.
  const isBehind = test.commandsLeft || session?.pullRequest?.state === "open";
  const stage =
    detail === null ? null : isBehind && detail.stage > 10 && detail.stage < 13 ? 10 : detail.stage;
  const opened = { key, startTab, tab: startTab ?? ("chat" as SessionTab) };
  const [view, setView] = useState(opened);
  // One choice for every chat.
  const [railOpen, setRailOpen] = useLocalStorage(TICKET_RAIL_KEY, false, Schema.Boolean);
  const current =
    view.key === key && (startTab === undefined || startTab === view.startTab) ? view : opened;
  const tab = session ? current.tab : "chat";
  // The chat stays mounted under another tab, so its keys must not answer or send unseen.
  const chatHidden = tab === "testing" || (tab === "interview" && !answerBox);
  const background = use(BackgroundThreadContext) || chatHidden;
  const hidden = use(HiddenThreadContext) || chatHidden;
  const waiting = detail !== null && detail.handoff.parked.length > 0;
  const [roomy, setRoomy] = useState(true);
  // Without room for both the panel shows; opening the rail then closes it.
  const panelOnly = panel.open && tab === "chat" && !roomy;
  const railShown = session !== null && railOpen && tab !== "testing" && !panelOnly;

  return (
    <div
      data-harness-session={session ? "" : undefined}
      data-harness-session-tab={session ? tab : undefined}
      className={cn(
        "group/session flex min-h-0 min-w-0 flex-1 flex-col",
        session && "gap-2.5 p-2.5",
      )}
    >
      {session ? (
        <SessionHeader
          session={session}
          stage={stage === null ? null : deliveryStage(stage)}
          stageShown={tab !== "chat" || !(isDone || gatesShown)}
          tab={tab}
          onTabChange={(next) => setView({ ...current, tab: next })}
          railShown={railShown}
          alert={detail === null ? null : ticketAlert(detail, waiting)}
          onToggleRail={() => {
            if (panelOnly) panel.onToggle();
            setRailOpen(!railShown);
          }}
          panel={panel}
          archive={archive}
          invoyerUrl={detail?.url}
        />
      ) : null}
      <div
        ref={(row) =>
          row === null
            ? undefined
            : observeResize(row, (entries) =>
                setRoomy(entries.at(-1)!.contentRect.width >= ROOM_FOR_PANEL_AND_RAIL),
              )
        }
        className={cn(
          "flex min-h-0 min-w-0 flex-1",
          session && "overflow-hidden rounded-xl bg-card",
        )}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className={tab === "chat" ? "contents" : "hidden"}>
            {gatesShown && !isDone && session?.pullRequest && detail !== null ? (
              <ShippingBar
                key={`${key} ${session.pullRequest.number}`}
                stage={detail.stage}
                test={test}
                pullRequest={session.pullRequest}
                merge={merge}
              />
            ) : null}
          </div>
          {tab === "chat" ? null : renderQuestions(tab, () => setView({ ...current, tab: "chat" }))}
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
          session === null || detail === null || ticket.onPost === null ? (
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
              environmentId={session.environmentId}
              ticket={detail}
              comments={ticket.comments}
              commentsError={ticket.commentsError}
              onPost={ticket.onPost}
              waiting={waiting}
            />
          )
        ) : null}
      </div>
    </div>
  );
}
