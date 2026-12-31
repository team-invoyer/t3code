import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { createAskedAtoms } from "@t3tools/client-runtime/harness/asked-again";
import { isAtomCommandOutcomeUnknown } from "@t3tools/client-runtime/state/runtime";
import { parseThreadKey } from "@t3tools/client-runtime/state/entities";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { use, useRef } from "react";

import { newMessageId } from "~/lib/utils";
import { environmentThreadShells } from "~/state/threads";

import { chatStepAtom } from "./nextSteps";
import { useSendToChat } from "./useSendToChat";
import { useSingleClick } from "./useSingleClick";

const askedAtom = createAskedAtoms({
  chatStepAtom,
  shellAtom: (key) => environmentThreadShells.quietThreadShellAtom(parseThreadKey(key)),
});

/** Changes when the chat rests anew: its buttons start over, and nothing is left of the last press. */
export const useRests = (chat: ScopedThreadRef): string => useAtomValue(askedAtom(chat)).rests;

/** Has a chat do what a button says, for one press until it rests again. */
export function useTellChat(
  chat: ScopedThreadRef,
  onTold: () => void,
): {
  /** The chat was asked something and is at it. After the owner's own words `tell` is null alone. */
  readonly isAsked: boolean;
  readonly busy: boolean;
  /** Null while nothing can be sent. `idOf` marks what is no word of the owner's own. */
  readonly tell: ((text: string, idOf?: (id: MessageId) => MessageId) => void) | null;
} {
  const gt = useGT();
  const registry = use(RegistryContext);
  const asked = askedAtom(chat);
  const { isAsked: isTold, isRemark } = useAtomValue(asked);
  const send = useSendToChat(chat);
  const { busy, run } = useSingleClick();
  // Sent again after an answer that was lost, the same words reach the chat once.
  const last = useRef<{ readonly text: string; readonly id: MessageId } | null>(null);
  const isOff = busy || isTold || send === null;
  return {
    isAsked: isTold && !isRemark,
    busy,
    tell: isOff
      ? null
      : (text, idOf) =>
          run(gt`Could not send the reply.`, async () => {
            if (last.current?.text !== text) {
              const id = newMessageId();
              last.current = { text, id: idOf === undefined ? id : idOf(id) };
            }
            registry.set(asked, idOf === undefined ? "remark" : "sent");
            const result = await send(last.current.id, text);
            if (result._tag === "Success") {
              last.current = null;
              registry.set(asked, "told");
              onTold();
            } else if (!isAtomCommandOutcomeUnknown(result)) registry.set(asked, "refused");
            return result;
          }),
  };
}
