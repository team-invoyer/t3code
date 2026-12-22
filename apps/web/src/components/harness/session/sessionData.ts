import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId, PullRequestState, ScopedThreadRef } from "@t3tools/contracts";
import type { TicketComment } from "@t3tools/contracts/tickets";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import {
  useProject,
  useQuietThreadProjection,
  useQuietThreadShellSelector,
  useThreadWorkspace,
} from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "~/state/vcs";

import type { PostOutcome } from "../ticket/TicketRail";
import {
  ticketCommentsQuery,
  ticketDetailQuery,
  ticketMergePullRequest,
  ticketPostComment,
} from "../ticket/ticketDetailData";
import { followedTicketAtom } from "./followedTicket";
import { LEADING_SEPARATOR } from "./testingRun";

export type DeliveryStage = "scoping" | "coding" | "testing" | "verified";

export interface HarnessSessionInfo {
  readonly environmentId: EnvironmentId;
  readonly ticketCode: string;
  readonly ticketTitle: string;
  /** The worktree's branch, or the project folder's current one for a session that runs there. */
  readonly branch: string | null;
  readonly pullRequest: {
    readonly number: number;
    readonly state: PullRequestState | null;
    readonly headBranch: string | null;
    readonly baseBranch: string | null;
  } | null;
}

const TICKET_CODE = /^[A-Z][A-Z0-9]*-\d+\b/;
const NO_PULL_REQUESTS: never[] = [];

/** Reads the ticket code a Harness session puts first in its thread title. */
function ticketFromThreadTitle(
  title: string | null | undefined,
): { readonly code: string; readonly title: string } | null {
  const text = title?.trim() ?? "";
  const code = TICKET_CODE.exec(text)?.[0];
  return code === undefined
    ? null
    : { code, title: text.slice(code.length).replace(LEADING_SEPARATOR, "") };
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
  const title = useQuietThreadShellSelector(threadRef, (shell) => shell?.title ?? null);
  const recordedBranch = useQuietThreadShellSelector(threadRef, (shell) => shell?.branch ?? null);
  const links = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.pullRequests ?? NO_PULL_REQUESTS,
  );
  const ticket = ticketFromThreadTitle(title);
  const folderStatus = useProjectFolderStatus(ticket === null ? null : threadRef);
  const branch = folderStatus === null ? recordedBranch : folderStatus.refName;
  if (ticket === null || threadRef === null) return null;
  const link = visibleThreadPullRequests(links).at(-1);
  return {
    environmentId: threadRef.environmentId,
    ticketCode: ticket.code,
    ticketTitle: ticket.title,
    branch,
    pullRequest:
      link === undefined
        ? null
        : {
            number: link.number,
            state: link.snapshot?.state ?? null,
            headBranch: link.snapshot?.headBranch ?? null,
            baseBranch: link.snapshot?.baseBranch ?? null,
          },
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
    ticket: AsyncResult.getOrElse(detail, () => null),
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

export type MergeOutcome =
  | { readonly ok: true; readonly sha: string | null }
  | { readonly ok: false; readonly message: string };

/** The owner's Merge click; null where this connection may not merge or the thread has no ticket. */
export function useSessionMerge(
  threadRef: ScopedThreadRef | null,
  session: HarnessSessionInfo | null,
): (() => Promise<MergeOutcome>) | null {
  const allowed = useAtomValue(
    ticketMergePullRequest.permissionAtom(session?.environmentId ?? null),
  );
  const merge = useAtomCommand(ticketMergePullRequest, { reportFailure: false });
  if (!allowed || session === null || threadRef === null) return null;
  return async () => {
    const result = await merge({
      environmentId: session.environmentId,
      input: { code: session.ticketCode, threadId: threadRef.threadId },
    });
    return result._tag === "Success"
      ? { ok: true, sha: result.value.sha }
      : { ok: false, message: causeMessage(result.cause) };
  };
}
