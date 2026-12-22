import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  resolveThreadRequest,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";

import { titleWithoutCode } from "../session/testingRun";

type Shell = EnvironmentThreadShell;
type Shells = ReadonlyArray<Shell>;
export type OwnerRequest = NonNullable<ReturnType<typeof resolveThreadRequest>>;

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

/**
 * The open sessions that wait on the owner, each request once. A parent repeats what its
 * sub-session asks; it counts for that only when the asking session is not in the list.
 */
export function ownerRequests(shells: Shells): ReadonlyMap<Shell, OwnerRequest> {
  const open = openShells(shells);
  const requests = new Map<Shell, OwnerRequest>();
  const repeats = { approval: new Set<Shell>(), user_input: new Set<Shell>() };
  for (const shell of open.values()) {
    const own = resolveThreadRequest({ ...shell, pendingSubagentRequest: null });
    if (own === null) continue;
    requests.set(shell, own);
    const repeated = repeats[own === "approval" ? "approval" : "user_input"];
    for (const above of chain(shell, open).slice(1)) repeated.add(above);
  }
  for (const shell of open.values()) {
    const repeated = shell.pendingSubagentRequest;
    if (repeated == null || requests.has(shell) || repeats[repeated].has(shell)) continue;
    requests.set(shell, repeated === "approval" ? "approval" : "input");
  }
  return requests;
}

export interface SidebarSession {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly state: ThreadListStatus;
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

/** Delegated by `delegate_task`: Claude's own subagents, side chats and workflow steps are not. */
export const isSubSession = (shell: Shell) =>
  shell.lineage.relationshipToParent === "subagent" &&
  shell.lineage.sideChat !== true &&
  shell.lineage.workflowStep !== true &&
  !isProviderNativeSubagentThread({
    lineage: shell.lineage,
    creationSource: shell.source.creationSource,
  });

/** A session of its own, in the sidebar and in Archived. */
export const isSession = (shell: Shell) => isRoot(shell) || isSubSession(shell);

const byCreation = (a: Shell, b: Shell) => a.createdAt.localeCompare(b.createdAt);

/**
 * Open coordinators with their sub-sessions, one group per ticket, so a coordinator that moved to
 * another account keeps its sub-sessions. Ordered by creation: rows never jump while work runs.
 */
export function sidebarSessions(shells: Shells): ReadonlyArray<SidebarCoordinator> {
  const open = openShells(shells);
  const nearest = (shell: Shell, is: (candidate: Shell) => boolean) =>
    chain(shell, open).find(is) ?? null;

  const waits = new Map<Shell, OwnerRequest>();
  for (const [shell, request] of ownerRequests(shells)) {
    const row = nearest(shell, isSession);
    if (row !== null && !waits.has(row)) waits.set(row, request);
  }
  const stateOf = (shell: Shell) => waits.get(shell) ?? ownListStatus(shell);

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
      const listed = roots.length > 0 ? rows : rows.filter((row) => stateOf(row) !== "ready");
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
        state: stateOf(shell),
        waiting: waits.has(shell),
      });
      const children = listed.filter((shell) => shell !== head).toSorted(byCreation);
      return [{ head, group: { ...row(head), ticketCode: code, children: children.map(row) } }];
    })
    .toSorted((a, b) => byCreation(b.head, a.head))
    .map(({ group }) => group);
}
