import type { TellWord } from "@t3tools/client-runtime/harness/asked-again";
import {
  ASK_TO_GO_LIVE,
  ASK_WITH_THE_COMMAND,
  notRightMessage,
} from "@t3tools/client-runtime/harness/step-copy";
import { wrapUpReplyMessageId } from "@t3tools/client-runtime/harness/step-reply";
import {
  type AtomCommandResult,
  isAtomCommandOutcomeUnknown,
} from "@t3tools/client-runtime/state/runtime";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useRef } from "react";

import { chatTurn, type StartTurn } from "./chatTurn";
import { useSingleTap } from "./useSingleTap";

/**
 * What the owner tells the chat of a test that asks nothing. Whether the chat has something already
 * is kept by `note`, as the message can outlive the component.
 */
export function useTellChat(
  { environmentId, threadId }: ScopedThreadRef,
  from: {
    /** The chat's own computer is connected and lets this phone write. */
    readonly canWrite: boolean;
    /** Null while the chat is not known. */
    readonly runtimeMode: RuntimeMode | null;
    readonly startTurn: StartTurn<AtomCommandResult<unknown, unknown>>;
    readonly note: (word: TellWord) => void;
    readonly newId: () => string;
  },
): {
  readonly busy: boolean;
  readonly error: string | null;
  /** Has the chat ask its question about going live; it is no yes itself. Null while it can't. */
  readonly askToGoLive: (() => void) | null;
  /** The same after its live step stopped at a command: the question then contains it. */
  readonly askAgain: (() => void) | null;
  readonly sayNotRight: ((remark: string) => void) | null;
} {
  const { busy, run, error } = useSingleTap();
  // Sent again after a lost connection, the same words reach the chat once.
  const last = useRef<{ readonly text: string; readonly id: string } | null>(null);
  const { runtimeMode } = from;
  const isOff = busy || !from.canWrite || runtimeMode === null;

  const tell = (
    text: string,
    messageId: (id: string) => MessageId,
    word: "sent" | "remark" = "sent",
  ) => {
    if (isOff) return;
    run(async () => {
      if (last.current?.text !== text) last.current = { text, id: from.newId() };
      const { id } = last.current;
      from.note(word);
      const result = await from.startTurn({
        environmentId,
        input: chatTurn({ threadId, id, messageId: messageId(id), text, runtimeMode }),
      });
      if (result._tag === "Success") {
        last.current = null;
        from.note("told");
      } else if (!isAtomCommandOutcomeUnknown(result)) from.note("refused");
      return result;
    });
  };
  return {
    busy,
    error,
    askToGoLive: isOff ? null : () => tell(ASK_TO_GO_LIVE, wrapUpReplyMessageId),
    askAgain: isOff ? null : () => tell(ASK_WITH_THE_COMMAND, wrapUpReplyMessageId),
    sayNotRight: isOff
      ? null
      : (remark) => {
          if (remark.trim() !== "") tell(notRightMessage(remark), MessageId.make, "remark");
        },
  };
}
