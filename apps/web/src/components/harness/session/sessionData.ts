import { lastAnswer } from "@t3tools/client-runtime/harness/computers";
import * as Option from "effect/Option";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { isSubSession } from "@t3tools/client-runtime/harness/ticket-groups";
import {
  codeInTitle,
  ticketCodeOf,
  ticketTitleIn,
  titleWithoutCode,
} from "@t3tools/client-runtime/harness/ticket-code";
import { testOfTicket } from "@t3tools/client-runtime/harness/tests";
import { waitsForChecks } from "@t3tools/client-runtime/harness/ticket-detail";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessTestState } from "@t3tools/contracts/harnessTests";
import type { PullRequestState } from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import {
  type TicketPullRequestHead,
  ownPullRequest,
  type TicketComment,
} from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { dockFloatingPreviewInPanel } from "~/components/preview/agentOpenedPreviews";
import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { shortcutLabelForCommand } from "~/keybindings";
import { closeRightPanel } from "~/lib/closeRightPanel";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { focusActivePanelTerminal } from "~/lib/terminalFocus";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  withoutConversationSurfaces,
} from "~/rightPanelStore";
import {
  useProject,
  useQuietThreadProjection,
  useQuietThreadShellSelector,
  useThreadWorkspace,
} from "~/state/entities";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "~/state/vcs";

import { testsAtom } from "../tests/testsData";
import type { PostOutcome } from "../ticket/TicketRail";
import {
  ticketCommentsQuery,
  ticketDetailQuery,
  ticketMergePullRequest,
  ticketPullRequestHead,
  ticketPostComment,
} from "../ticket/ticketDetailData";
import { followedTicketAtom } from "./followedTicket";

export type DeliveryStage = "scoping" | "coding" | "testing" | "verified";

export interface HarnessSessionInfo {
  readonly environmentId: EnvironmentId;
  readonly ticketCode: string;
  readonly ticketTitle: string;
  /**
   * The worktree's branch; for a session in the project folder its open pull request's, else the
   * folder's current one.
   */
  readonly branch: string | null;
  readonly pullRequest: {
    readonly number: number;
    readonly state: PullRequestState | null;
    readonly headBranch: string | null;
    readonly baseBranch: string | null;
  } | null;
}

const NO_PULL_REQUESTS: never[] = [];

function shownPullRequest(
  links: ReadonlyArray<ThreadPullRequestLink>,
): HarnessSessionInfo["pullRequest"] {
  const link = ownPullRequest(links);
  return link === undefined
    ? null
    : {
        number: link.number,
        state: link.snapshot?.state ?? null,
        headBranch: link.snapshot?.headBranch ?? null,
        baseBranch: link.snapshot?.baseBranch ?? null,
      };
}

/**
 * The code of the ticket a session runs under: its Invoyer link, which the server checks before a
 * merge, else its parent session's link. The owner can rename a session, so a title counts only
 * when there is no link.
 */
function useSessionTicketCode(threadRef: ScopedThreadRef | null, title: string): string | null {
  const own = useQuietThreadShellSelector(threadRef, (shell) => shell && ticketCodeOf(shell));
  const parentId = useQuietThreadShellSelector(threadRef, (shell) =>
    shell && isSubSession(shell) ? shell.lineage.parentThreadId : null,
  );
  const parents = useQuietThreadShellSelector(
    threadRef === null || parentId === null
      ? null
      : scopeThreadRef(threadRef.environmentId, parentId),
    (shell) => shell && ticketCodeOf(shell),
  );
  return own ?? parents ?? codeInTitle(title);
}

/**
 * Live git status of the project folder, for a thread that runs in it. Null for a thread with
 * its own worktree and until the status loads.
 */
function useProjectFolderStatus(threadRef: ScopedThreadRef | null) {
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(
    threadRef === null || workspace === null || workspace.worktreePath !== null
      ? null
      : scopeProjectRef(threadRef.environmentId, workspace.projectId),
  );
  return useAtomValue(
    threadRef === null || project === null
      ? NO_CHAT_GIT_STATUS_ATOM
      : chatGitStatusAtom(
          vcsEnvironment.status({
            environmentId: threadRef.environmentId,
            input: { cwd: project.workspaceRoot },
          }),
        ),
  );
}

/** The Harness ticket bound to a thread, or null when the thread has no ticket. */
export function useHarnessSession(threadRef: ScopedThreadRef | null): HarnessSessionInfo | null {
  const title = useQuietThreadShellSelector(threadRef, (shell) => shell?.title.trim() ?? "");
  const recordedBranch = useQuietThreadShellSelector(threadRef, (shell) => shell?.branch ?? null);
  const links = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.pullRequests ?? NO_PULL_REQUESTS,
  );
  const ticketCode = useSessionTicketCode(threadRef, title);
  const folderStatus = useProjectFolderStatus(ticketCode === null ? null : threadRef);
  const pullRequest = shownPullRequest(links);
  // Chats that share the folder switch it under each other; an open pull request's branch is its own.
  const ownBranch = pullRequest?.state === "open" ? pullRequest.headBranch : null;
  const branch = folderStatus === null ? recordedBranch : (ownBranch ?? folderStatus.refName);
  if (ticketCode === null || threadRef === null) return null;
  return {
    environmentId: threadRef.environmentId,
    ticketCode,
    ticketTitle: titleWithoutCode(title, ticketCode),
    branch,
    pullRequest,
  };
}

/** Where the Invoyer stage sits on the header strip; blocked (13) marks none, like the stage bar. */
export function deliveryStage(stage: number): DeliveryStage | null {
  if (stage < 1 || stage > 12) return null;
  return stage <= 5 ? "scoping" : stage <= 7 ? "coding" : stage <= 11 ? "testing" : "verified";
}

const causeMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

const IDLE = Atom.make(AsyncResult.initial<never, never>()).pipe(
  Atom.withLabel("harness-session-ticket:idle"),
);

/**
 * The session's ticket from Invoyer, through the same queries as the ticket detail page.
 * Takes null outside a Harness session so the frame keeps one shape and ChatView never remounts.
 */
export function useSessionTicket(
  threadRef: ScopedThreadRef | null,
  session: HarnessSessionInfo | null,
  onScreen: boolean,
) {
  const query =
    session === null
      ? null
      : { environmentId: session.environmentId, input: { code: session.ticketCode } };
  const detail = useAtomValue(
    query === null || threadRef === null
      ? IDLE
      : onScreen
        ? followedTicketAtom(threadRef, query.input.code)
        : ticketDetailQuery(query),
  );
  const commentsAtom = query === null ? IDLE : ticketCommentsQuery(query);
  const comments = useAtomValue(commentsAtom);
  const refreshComments = useAtomRefresh(commentsAtom);
  const postComment = useAtomCommand(ticketPostComment, { reportFailure: false });
  const onPost =
    query === null
      ? null
      : async (text: string): Promise<PostOutcome> => {
          const result = await postComment({ ...query, input: { ...query.input, text } });
          if (result._tag !== "Success")
            return { kind: "failed", message: causeMessage(result.cause) };
          refreshComments();
          return result.value.outcome === "confirmed"
            ? { kind: "confirmed" }
            : { kind: "not-confirmed", message: result.value.message };
        };
  return {
    // A failed request keeps the last ticket it read.
    ticket: Option.getOrNull(lastAnswer(detail)),
    ticketError: detail._tag === "Failure" ? causeMessage(detail.cause) : null,
    comments:
      comments._tag === "Success"
        ? [...comments.value.comments].toSorted((a: TicketComment, b: TicketComment) =>
            a.createdAt.localeCompare(b.createdAt),
          )
        : null,
    commentsError: comments._tag === "Failure" ? causeMessage(comments.cause) : null,
    onPost,
  };
}

export type SessionTicket = ReturnType<typeof useSessionTicket>;

/**
 * True while the thread's composer holds a question the owner can answer. Under a maximized right
 * panel the composer is out of sight and takes no clicks.
 */
export function useAnswerBox(
  threadRef: ScopedThreadRef | null,
  session: HarnessSessionInfo | null,
): boolean {
  const detail = useQuietThreadProjection(session === null ? null : threadRef);
  const covered = useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, threadRef);
    return panel.isOpen && panel.maximized === true;
  });
  return (
    detail !== null &&
    !covered &&
    derivePendingThreadRequests(detail.projection).userInputs.length > 0
  );
}

export interface SessionPanel {
  readonly open: boolean;
  readonly shortcutLabel: string | null;
  readonly onToggle: () => void;
}

/** T3's right panel of this chat, for the header's button; it does what the shortcut does. */
export function useSessionPanel(threadRef: ScopedThreadRef | null): SessionPanel {
  const poppedOut = useOwnerWindow() !== window;
  // As a sheet it lies over the whole page, so it takes no room from the chat.
  const sheet = useRightPanelSheetLayout();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const isOpen = useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, threadRef);
    return (poppedOut ? withoutConversationSurfaces(panel) : panel).isOpen;
  });
  return {
    open: isOpen && !sheet,
    shortcutLabel: shortcutLabelForCommand(keybindings, "rightPanel.toggle"),
    onToggle: () => {
      if (threadRef === null) return;
      const { byThreadKey, toggleVisibility } = useRightPanelStore.getState();
      if (isOpen) {
        closeRightPanel(threadRef, selectActiveRightPanelSurface(byThreadKey, threadRef));
        return;
      }
      toggleVisibility(threadRef, poppedOut);
      dockFloatingPreviewInPanel(threadRef);
      focusActivePanelTerminal(threadRef);
    },
  };
}

/** What the ticket's newest test says about shipping. */
export interface SessionTest {
  /** Undefined without a test, and then the stage says whether it passed. */
  readonly state: HarnessTestState | null | undefined;
  /** Commands of the owner's OK have not all run, whatever the stage says. */
  readonly commandsLeft: boolean;
}

export function useTestState(session: HarnessSessionInfo | null): SessionTest {
  const state = useAtomValue(testsAtom, ({ tests }) =>
    session === null
      ? undefined
      : testOfTicket(tests, session.environmentId, session.ticketCode)?.test.state,
  );
  const commandsLeft = useAtomValue(testsAtom, ({ tests }) => {
    if (session === null) return false;
    const test = testOfTicket(tests, session.environmentId, session.ticketCode)?.test;
    return test?.commandsWait === true || test?.liveStep?.commands === true;
  });
  return { state, commandsLeft };
}

interface Refused {
  readonly ok: false;
  readonly message: string;
  /** Nothing is wrong: the pull request's checks still run. */
  readonly waits?: true;
}
const refusedBy = (cause: Cause.Cause<unknown>): Refused => ({
  ok: false,
  message: causeMessage(cause),
  ...(waitsForChecks(cause) && { waits: true }),
});
export type HeadOutcome = ({ readonly ok: true } & TicketPullRequestHead) | Refused;
/** `told` is whether the chat got its note, without which it does not go on by itself. */
export type MergeOutcome = { readonly ok: true; readonly told: boolean } | Refused;

export interface ThreadMerge {
  readonly ticket: { readonly code: string; readonly title: string | null };
  readonly pullRequest: NonNullable<HarnessSessionInfo["pullRequest"]>;
  /** What a merge of this pull request would do now, in one read from its host. */
  readonly readHead: (number: number) => Promise<HeadOutcome>;
  /** Merges what the owner was shown; the server refuses anything else. */
  readonly merge: (
    shown: { readonly number: number } & TicketPullRequestHead,
  ) => Promise<MergeOutcome>;
}

/**
 * The owner's Merge click on a chat's pull request; null where this connection may not merge, or
 * the chat has no pull request or no Invoyer link of its own, without which the server refuses.
 */
export function useThreadMerge(threadRef: ScopedThreadRef | null): ThreadMerge | null {
  const allowed = useAtomValue(
    ticketMergePullRequest.permissionAtom(threadRef?.environmentId ?? null),
  );
  const merge = useAtomCommand(ticketMergePullRequest, { reportFailure: false });
  const readHead = useAtomCommand(ticketPullRequestHead, { reportFailure: false });
  const code = useQuietThreadShellSelector(threadRef, (shell) => shell && ticketCodeOf(shell));
  const title = useQuietThreadShellSelector(threadRef, (shell) =>
    shell === null || code === null ? null : ticketTitleIn([shell], code),
  );
  const links = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.pullRequests ?? NO_PULL_REQUESTS,
  );
  const pullRequest = shownPullRequest(links);
  if (!allowed || code === null || pullRequest === null || threadRef === null) return null;
  const { environmentId, threadId } = threadRef;
  return {
    ticket: { code, title },
    pullRequest,
    readHead: async (number) => {
      const result = await readHead({ environmentId, input: { code, threadId, number } });
      return result._tag === "Success" ? { ok: true, ...result.value } : refusedBy(result.cause);
    },
    merge: async (shown) => {
      const result = await merge({ environmentId, input: { code, threadId, ...shown } });
      return result._tag === "Success"
        ? { ok: true, told: result.value.told }
        : refusedBy(result.cause);
    },
  };
}
