import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import { useOfflineComputer } from "../computers";

/** Sends the owner's words to a chat, after what it does now. Null while that can't be done. */
export function useSendToChat(threadRef: ScopedThreadRef) {
  const { environmentId, threadId } = threadRef;
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const mayOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const runtimeMode = useQuietThreadShellSelector(threadRef, (shell) => shell?.runtimeMode ?? null);
  const offline = useOfflineComputer(environmentId) !== null;
  if (runtimeMode === null || !mayOperate || offline) return null;
  return (messageId: MessageId, text: string) =>
    startTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId, role: "user", text, attachments: [] },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
}
