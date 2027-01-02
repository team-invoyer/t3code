import { isThreadId, visitOf } from "@t3tools/client-runtime/harness/visit-of";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * Records that the owner was in a chat they acted on without opening it. The alerts go by that:
 * without it, the chat's next stop would stay quiet.
 */
export function useRecordVisit(): (threadRef: ScopedThreadRef) => void {
  const visit = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  return (threadRef) => {
    // Only a note: it must never break what the owner just did.
    const shell = isThreadId(threadRef.threadId) ? readThreadShell(threadRef) : null;
    if (shell !== null) void visit(visitOf(shell));
  };
}
