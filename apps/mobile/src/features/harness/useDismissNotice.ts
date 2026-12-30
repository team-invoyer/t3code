import type { ChatSteps } from "@t3tools/client-runtime/harness/next-steps";
import { chatsToVisit } from "@t3tools/client-runtime/harness/visit-of";
import type { WaitingItem } from "@t3tools/client-runtime/harness/waiting-items";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useSingleTap } from "./useSingleTap";

/** The owner's Dismiss on a notice. Its chat was seen with it, as if the owner had opened it. */
export function useDismissNotice(
  {
    environmentId,
    action,
    dismissNotice,
  }: Pick<WaitingItem, "environmentId" | "action" | "dismissNotice">,
  from: {
    readonly dismiss: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly id: string };
    }) => Promise<AtomCommandResult<unknown, unknown>>;
    readonly steps: () => ChatSteps;
    readonly recordVisit: (threadRef: ScopedThreadRef) => void;
  },
): {
  readonly busy: boolean;
  /** Null for what is no notice. */
  readonly dismiss: (() => void) | null;
  readonly error: string | null;
} {
  const { busy, run, error } = useSingleTap({ once: true });
  const id = action.type === "notice" ? action.id : dismissNotice;
  const send = async (notice: string) => {
    // Read before, as a wait that is over no longer says whose it was.
    const chats =
      action.type === "thread"
        ? chatsToVisit(from.steps(), environmentId, [action.thread.threadId])
        : [];
    const result = await from.dismiss({ environmentId, input: { id: notice } });
    if (result._tag === "Success") chats.forEach(from.recordVisit);
    return result;
  };
  return {
    busy,
    error,
    dismiss: id === undefined ? null : () => run(() => send(id)),
  };
}
