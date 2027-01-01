import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ticketOfChat } from "@t3tools/client-runtime/harness/computers";
import { offersLook } from "@t3tools/client-runtime/harness/step-copy";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessTestQuestion } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useQuietThreadShell } from "../../state/entities";
import { chatStepAtom } from "../../state/harness";
import { NO_QUESTION, testRemarkAtom, writeTestRemark } from "../../state/testRemarks";
import { appendComposerDraftText, getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { useChatTest } from "./TestAskCard";

/** Adds it to what the owner already wrote in the chat's message box. */
export function writeIntoChat({ environmentId, threadId }: ScopedThreadRef, text: string): void {
  const draft = scopedThreadKey(environmentId, threadId);
  const written = getComposerDraftSnapshot(draft).text.trim() !== "";
  appendComposerDraftText(draft, written ? `\n\n${text}` : text);
}

/**
 * What the owner wrote under "Not right" and did not send, once its question is gone: the test went
 * live, was answered elsewhere, or its chat went on. It is theirs until they send or discard it.
 */
export function KeptRemark(props: {
  readonly environmentId: EnvironmentId;
  readonly ticket: string;
  /** The open one: what was written to it stands behind its own "Not right". */
  readonly question: Pick<HarnessTestQuestion, "requestId"> | null;
  /** They can write about it although it asks nothing. */
  readonly hasField?: boolean;
  /** Null without a chat. */
  readonly toChat: ((text: string) => void) | null;
  readonly className?: string;
}) {
  const gt = useGT();
  const { environmentId, ticket, question, hasField = false, toChat } = props;
  const { asked, text } = useAtomValue(testRemarkAtom(environmentId, ticket));
  if (text.trim() === "" || asked === question?.requestId || (hasField && asked === NO_QUESTION))
    return null;
  const drop = () => writeTestRemark(environmentId, ticket, { text: "", asked });
  return (
    <View className={cn("gap-2.5 rounded-2xl bg-subtle px-3.5 py-3", props.className)}>
      <View className="gap-0.5">
        <AppText className="text-xs text-foreground-secondary">{gt`Not right, not sent`}</AppText>
        <AppText selectable numberOfLines={4} className="text-sm text-foreground">
          {text}
        </AppText>
      </View>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button size="compact" label={gt`Discard`} onPress={drop} />
        {toChat === null ? null : (
          <Button
            size="compact"
            tone="primary"
            label={gt`Put it in the chat`}
            onPress={() => {
              toChat(text);
              drop();
            }}
          />
        )}
      </View>
    </View>
  );
}

/** The same over the message box of the ticket's chat, while no test asks there. */
export function ChatKeptRemark({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const shell = useQuietThreadShell(threadRef);
  const asked = useChatTest(threadRef);
  const ticket = shell === null ? null : ticketOfChat(shell);
  const hasField = useAtomValue(chatStepAtom(threadKey(threadRef)), offersLook);
  if (shell === null || ticket === null || asked !== null) return null;
  const chat = scopeThreadRef(shell.environmentId, shell.id);
  return (
    <KeptRemark
      environmentId={shell.environmentId}
      ticket={ticket}
      question={null}
      hasField={hasField}
      toChat={(text) => writeIntoChat(chat, text)}
      className="mx-3 mb-2"
    />
  );
}
