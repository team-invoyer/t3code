import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { TestAt } from "@t3tools/client-runtime/harness/tests";
import { use } from "react";

import { BackgroundThreadContext } from "~/components/chat/backgroundThread";

import { followParts } from "../useMoreBelow";
import { cardIsCrampedAtom, hidesLines } from "./cardRoom";
import { TestPanel } from "./TestPanel";

/**
 * In a chat, in place of its message box and of its plain question: the test it asks about. Not
 * while the Testing tab shows the same test, so that it can be answered in one place only.
 */
export function ChatTest({ at }: { readonly at: TestAt }) {
  const registry = use(RegistryContext);
  const asking = at.test.question?.threadId;
  // Only its text goes into the ref: the card is measured anew for another chat, not for a new record.
  const chat = asking === undefined ? null : threadKey({ ...at, threadId: asking });
  const isCramped = useAtomValue(cardIsCrampedAtom(chat ?? ""));
  if (use(BackgroundThreadContext)) return null;
  return (
    <div
      ref={(card) => {
        if (card === null || chat === null) return;
        const cramped = cardIsCrampedAtom(chat);
        const stop = followParts(card, () => {
          if (hidesLines(card)) registry.set(cramped, true);
        });
        return () => {
          stop();
          registry.set(cramped, false);
        };
      }}
      className="flex max-h-[min(42rem,72dvh)] min-h-0 flex-col overflow-clip rounded-harness-card border border-input bg-card"
      data-harness-chat-test=""
      data-cramped={isCramped ? "" : undefined}
    >
      <TestPanel at={at} place="chat" showChat={null} openChat={null} />
    </div>
  );
}
