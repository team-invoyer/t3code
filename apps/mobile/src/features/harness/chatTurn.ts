import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  CommandId,
  type EnvironmentId,
  type MessageId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";

export type StartTurn<Result> = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: StartThreadTurnInput;
}) => Promise<Result>;

/** Words for a chat from outside its message box: they wait until it is done with what it does. */
export const chatTurn = (turn: {
  readonly threadId: ThreadId;
  /** The same one again sends nothing twice. */
  readonly id: string;
  readonly messageId: MessageId;
  readonly text: string;
  readonly runtimeMode: RuntimeMode;
}): StartThreadTurnInput => ({
  commandId: CommandId.make(turn.id),
  threadId: turn.threadId,
  message: { messageId: turn.messageId, role: "user", text: turn.text, attachments: [] },
  runtimeMode: turn.runtimeMode,
  interactionMode: "default",
  dispatchMode: "queue",
  creationSource: "mobile",
  resendAfterSocketLoss: false,
});
