import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import {
  type HarnessChatStep,
  isSubSession as isDelegated,
  waitsOnOwner,
} from "@t3tools/contracts/harnessSessions";
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";

import { titleWithoutCode } from "../session/testingRun";
import type { ChatSteps } from "../steps/nextSteps";

type Shell = EnvironmentThreadShell;
type Shells = ReadonlyArray<Shell>;

const keyOf = (shell: Shell, threadId: ThreadId = shell.id) =>
  threadKey({ environmentId: shell.environmentId, threadId });

/** `shell`, then the open sessions above it. */
function chain(shell: Shell, open: ReadonlyMap<string, Shell>): ReadonlyArray<Shell> {
  const found = new Set<Shell>();
  let at: Shell | undefined = shell;
  while (at !== undefined && !found.has(at)) {
    found.add(at);
    const parentId: ThreadId | null = at.lineage.parentThreadId;
    at = parentId === null ? undefined : open.get(keyOf(at, parentId));
  }
  return [...found];
}

const openShells = (shells: Shells): ReadonlyMap<string, Shell> =>
  new Map(
    shells.filter((shell) => shell.archivedAt === null).map((shell) => [keyOf(shell), shell]),
  );

/** What the session does itself, without the request it repeats for a sub-session. */
export const ownListStatus = (shell: Shell): ThreadListStatus =>
  resolveThreadListStatus({ ...shell, pendingSubagentRequest: null });

export interface SidebarSession {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly state: ThreadListStatus;
  /** What comes next in it; null until the server has said. */
  readonly chat: HarnessChatStep | null;
  /** It waits on the owner itself; a coordinator does not repeat its sub-sessions here. */
  readonly waiting: boolean;
}

export interface SidebarCoordinator extends SidebarSession {
  readonly ticketCode: string | null;
  readonly children: ReadonlyArray<SidebarSession>;
}

/** A session's Invoyer link, the only one of its issues that is its ticket. */
export function ticketLinkOf(
  shell: Pick<Shell, "issues">,
): { readonly code: string; readonly title: string } | null {
  for (const link of shell.issues ?? []) {
    const code = link.tracker === "invoyer" ? harnessTaskCode(link.key) : null;
    if (code !== null) return { code, title: link.title };
  }
  return null;
}

/** The client's side of the server's `ticketCodeOf`. */
export const ticketCodeOf = (shell: Pick<Shell, "issues">): string | null =>
  ticketLinkOf(shell)?.code ?? null;

const isRoot = (shell: Shell) => isListedThreadLineage(shell.lineage);

export const isSubSession = (shell: Shell) =>
  isDelegated({ lineage: shell.lineage, creationSource: shell.source.creationSource });

/** A session of its own, in the sidebar and in Archived. */
export const isSession = (shell: Shell) => isRoot(shell) || isSubSession(shell);

const byCreation = (a: Shell, b: Shell) => a.createdAt.localeCompare(b.createdAt);

/**
 * Open coordinators with their sub-sessions, one group per ticket, so a coordinator that moved to
 * another account keeps its sub-sessions. Groups that wait on the owner come first, the longest
 * wait at the top; the others by creation, so rows never jump while work runs.
 */
export function sidebarSessions(
  shells: Shells,
  steps: ChatSteps,
): ReadonlyArray<SidebarCoordinator> {
  const open = openShells(shells);
  const nearest = (shell: Shell, is: (candidate: Shell) => boolean) =>
    chain(shell, open).find(is) ?? null;

  const chatOf = (shell: Shell) => steps.get(keyOf(shell)) ?? null;
  const waits = (shell: Shell) => {
    const chat = chatOf(shell);
    return chat !== null && waitsOnOwner(chat);
  };

  const groups = new Map<string, { readonly code: string | null; readonly rows: Array<Shell> }>();
  for (const shell of open.values()) {
    if (!isSession(shell)) continue;
    // A sub-session runs under its coordinator's ticket; its own link is for when that one is gone.
    const root = nearest(shell, isRoot) ?? shell;
    const code = ticketCodeOf(root);
    const key = code ?? keyOf(root);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { code, rows: [shell] });
    else group.rows.push(shell);
  }

  return [...groups.values()]
    .flatMap(({ code, rows }) => {
      const roots = rows.filter(isRoot);
      // Archiving a coordinator leaves its sub-sessions open: idle ones have nothing to show here.
      const listed =
        roots.length > 0
          ? rows
          : rows.filter((row) => waits(row) || ownListStatus(row) !== "ready");
      const coordinators = roots.filter((root) => root.lineage.parentThreadId === null);
      const head = [coordinators, roots, listed]
        .find((candidates) => candidates.length > 0)
        ?.toSorted(byCreation)
        .at(-1);
      if (head === undefined) return [];
      const row = (shell: Shell): SidebarSession => ({
        threadRef: scopeThreadRef(shell.environmentId, shell.id),
        // Only the head's row shows the code, so a sub-session named by it alone keeps its name.
        title: titleWithoutCode(shell.title, code) || (shell === head ? "" : shell.title),
        state: ownListStatus(shell),
        chat: chatOf(shell),
        waiting: waits(shell),
      });
      const children = listed.filter((shell) => shell !== head).toSorted(byCreation);
      const since = listed
        .flatMap((shell) => (waits(shell) ? [chatOf(shell)!.since] : []))
        .toSorted()[0];
      return [
        { head, since, group: { ...row(head), ticketCode: code, children: children.map(row) } },
      ];
    })
    .toSorted((a, b) =>
      a.since === undefined || b.since === undefined
        ? Number(a.since === undefined) - Number(b.since === undefined) ||
          byCreation(b.head, a.head)
        : a.since.localeCompare(b.since),
    )
    .map(({ group }) => group);
}
