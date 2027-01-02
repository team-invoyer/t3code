import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";

import type { VisitThreadInput } from "../operations/commands.ts";
import { threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { ChatSteps } from "./nextSteps.ts";

/**
 * What opening a chat records. It has to count as an open: a visit is dated by the chat's last
 * change, which can be older than what its alert was about.
 */
export const visitOf = (
  shell: Pick<EnvironmentThreadShell, "environmentId" | "id" | "updatedAt">,
): { readonly environmentId: EnvironmentId; readonly input: VisitThreadInput } => ({
  environmentId: shell.environmentId,
  input: { threadId: shell.id, visitedAt: shell.updatedAt, opened: true },
});

/** An id out of an answer is any text, and looking up one that is no thread's throws. */
export const isThreadId = Schema.is(ThreadId);

/** The chats whose alerts tell of these: a sub-session's wait is its ticket's chat's. */
export function chatsToVisit(
  steps: ChatSteps,
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<string>,
): ReadonlyArray<ScopedThreadRef> {
  const refOf = (id: string) => ({ environmentId, threadId: id as ThreadId });
  const ids = threadIds.map((id) => steps.get(threadKey(refOf(id)))?.asksIn ?? id);
  return [...new Set(ids)].map(refOf);
}
