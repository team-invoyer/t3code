import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { stepCopy } from "@t3tools/client-runtime/harness/step-copy";
import { testRow } from "@t3tools/client-runtime/harness/test-card";
import { type TestAt, testOfChat } from "@t3tools/client-runtime/harness/tests";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { chatStepAtom, testsAtom } from "../../state/harness";
import { CardText, useLargeText } from "./CardText";

/**
 * The test a chat's question is about, once it can be shown. Without one the chat keeps its plain
 * question, or nobody could answer it.
 */
export const useChatTest = (threadRef: ScopedThreadRef): TestAt | null =>
  useAtomValue(testsAtom, ({ tests }) => {
    const at = testOfChat(tests, threadRef);
    return at?.test.record ? at : null;
  });

/** `useChatTest`, only while this request of the chat is the one about it. */
export const useAsksAboutTest = (
  threadRef: ScopedThreadRef,
  requestId: RuntimeRequestId | null,
): boolean => {
  const at = useChatTest(threadRef);
  return requestId !== null && at?.test.question?.requestId === requestId;
};

/** In a chat, in place of its question about a test: the way to the test, where it is answered. */
export function TestAskCard({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const m = useMessages();
  const navigation = useNavigation();
  const at = useChatTest(threadRef);
  const chat = useAtomValue(chatStepAtom(threadKey(threadRef)));
  const large = useLargeText();
  if (at === null) return null;
  const copy = chat?.step.kind === "request" ? stepCopy(chat.step, m) : null;
  const { group, state, verb } = testRow(at.test, m);
  // A yes that waits for checks goes on by itself.
  const waits = group === "waits";
  return (
    <View
      className={cn(
        "gap-3 rounded-2xl border px-3.5 py-3",
        waits ? "border-warning-border bg-warning" : "border-transparent bg-subtle",
        !large && "flex-row items-center",
      )}
    >
      <CardText className={cn("gap-0.5", !large && "min-w-0 flex-1")}>
        <AppText className="text-base font-t3-bold text-foreground">
          {
            // Its button can read just like its title.
            copy === null || copy.title === verb?.label ? state.text : copy.title
          }
        </AppText>
        {copy?.detail == null ? null : (
          <AppText className="text-sm text-foreground-secondary">{copy.detail}</AppText>
        )}
      </CardText>
      <Button
        size="compact"
        fullWidth={large}
        tone={waits ? "primary" : "secondary"}
        label={verb?.label ?? state.text}
        onPress={() =>
          navigation.navigate("HarnessTest", {
            environmentId: String(at.environmentId),
            ticket: at.test.ticket,
          })
        }
      />
    </View>
  );
}
