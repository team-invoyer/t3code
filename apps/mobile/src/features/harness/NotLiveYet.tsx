import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { Asked } from "@t3tools/client-runtime/harness/asked-again";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessTestRow } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useQuietThreadShell } from "../../state/entities";
import { askedAtom, connectedAtom } from "../../state/harness";
import { useEnvironmentScope } from "../../state/session";
import { NO_QUESTION, testRemarkAtom, writeTestRemark } from "../../state/testRemarks";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRecordVisit } from "./useRecordVisit";
import { useTellChat } from "./useTellChat";
import { useTicketChat } from "./useTicketChat";

/** The buttons are for one press each until the chat rests again; the key drops an old fault. */
function useAsked(chat: ScopedThreadRef) {
  const { isAsked, isRemark, rests } = useAtomValue(askedAtom(chat));
  return { key: `${threadKey(chat)} ${rests}`, isAsked, isRemark };
}

/** The chat of a test the owner keeps from the live system; null for any other. */
export function useNotLiveYet(
  environmentId: EnvironmentId,
  { commandsWait, liveStep, parked, question, ticket }: HarnessTestRow,
): ScopedThreadRef | null {
  const threadId = useTicketChat(environmentId, ticket);
  return threadId !== null &&
    question === null &&
    liveStep === undefined &&
    (parked === true || commandsWait === true)
    ? scopeThreadRef(environmentId, threadId)
    : null;
}

/** `useTellChat` for a chat of this app. */
export function useTellTicketsChat(chat: ScopedThreadRef, onTold?: () => void) {
  const shell = useQuietThreadShell(chat);
  const connected = useAtomValue(connectedAtom(chat.environmentId));
  const mayOperate = useEnvironmentScope(chat.environmentId, AuthOrchestrationOperateScope);
  const recordVisit = useRecordVisit();
  return useTellChat(chat, {
    canWrite: connected && mayOperate,
    runtimeMode: shell?.runtimeMode ?? null,
    startTurn: useAtomCommand(threadEnvironment.startTurn, { reportFailure: false }),
    note: (word) => {
      appAtomRegistry.set(askedAtom(chat), word);
      if (word !== "told") return;
      recordVisit(chat);
      onTold?.();
    },
    newId: uuidv4,
  });
}

/** Within reach of the thumb, under the page of a test. */
export function AnswerBar(props: { readonly children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      className="gap-2 border-t border-border bg-screen px-3 pt-3"
      style={{ paddingBottom: Math.max(insets.bottom, 12) }}
    >
      {props.children}
    </View>
  );
}

/**
 * Has a chat ask about going live: what waits, or `again` with the command its live step stopped at.
 * For a row that wraps: a fault takes a line of its own.
 */
export function AskChat(props: { readonly chat: ScopedThreadRef; readonly again: boolean }) {
  const { key, ...asked } = useAsked(props.chat);
  return <AskChatButton key={key} {...props} {...asked} />;
}

function AskChatButton({
  chat,
  again,
  isAsked,
  isRemark,
}: Parameters<typeof AskChat>[0] & Pick<Asked, "isAsked" | "isRemark">) {
  const gt = useGT();
  const { askAgain, askToGoLive, busy, error } = useTellTicketsChat(chat);
  const ask = again ? askAgain : askToGoLive;
  const label = again
    ? gt({ context: "verb, the chat asks about a command once more" })`Ask me again`
    : gt`Put it live`;
  return (
    <>
      <Button
        size="compact"
        tone={again ? "primary" : "secondary"}
        answers={`${chat.threadId} ${again ? "ask again" : "put it live"}`}
        label={isAsked && !isRemark ? gt`Asked` : label}
        loading={busy}
        disabled={ask === null || isAsked}
        onPress={() => ask?.()}
      />
      {error === null ? null : (
        <View className="w-full">
          <ErrorBanner message={error} />
        </View>
      )}
    </>
  );
}

/**
 * The owner said "not live yet", so nothing is asked. "Put it live" has the chat ask again, and what
 * is not right goes there in the owner's words.
 */
export function NotLiveYet(props: { readonly ticket: string; readonly chat: ScopedThreadRef }) {
  const { key, ...asked } = useAsked(props.chat);
  return <Answers key={key} {...props} {...asked} />;
}

function Answers({
  chat,
  ticket,
  isAsked,
  isRemark,
}: Parameters<typeof NotLiveYet>[0] & Pick<Asked, "isAsked" | "isRemark">) {
  const gt = useGT();
  const navigation = useNavigation();
  const { askToGoLive, busy, error } = useTellTicketsChat(chat);
  // Written to a question that is gone, it goes on in the field that opens.
  const { text } = useAtomValue(testRemarkAtom(chat.environmentId, ticket));
  return (
    <AnswerBar>
      {error === null ? null : <ErrorBanner message={error} />}
      <Button
        fullWidth
        tone="primary"
        answers={`${ticket} ${chat.threadId}`}
        label={isAsked && !isRemark ? gt`Asked` : gt`Put it live`}
        loading={busy}
        disabled={askToGoLive === null || isAsked}
        onPress={() => askToGoLive?.()}
      />
      <Button
        fullWidth
        label={gt`Not right`}
        disabled={busy || isAsked}
        onPress={() => {
          if (text !== "") {
            writeTestRemark(chat.environmentId, ticket, { text, asked: NO_QUESTION });
          }
          navigation.navigate("HarnessTestNotRight", {
            environmentId: String(chat.environmentId),
            ticket,
          });
        }}
      />
    </AnswerBar>
  );
}
