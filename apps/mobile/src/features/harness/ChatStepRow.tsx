import { useAtomValue } from "@effect/atom-react";
import { type ChatAtStep, keyOf } from "@t3tools/client-runtime/harness/next-steps";
import { isLiveBroken, stepCopy } from "@t3tools/client-runtime/harness/step-copy";
import { testRow } from "@t3tools/client-runtime/harness/test-card";
import { ticketCodeOf } from "@t3tools/client-runtime/harness/ticket-code";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useWindowDimensions, View } from "react-native";
import { useResolveClassNames } from "uniwind";

import { useNowMinuteMs } from "../../lib/clock";
import { connectedAtom } from "../../state/harness";
import { ThreadSwipeable, type ThreadSwipeAccessibility } from "../home/thread-swipe-actions";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { asideLabel } from "./asideLabel";
import type { RowSwipes } from "./rowSwipes";
import { StepButtons, useChatStepActions } from "./StepActions";
import { useChatTest } from "./TestAskCard";
import { WaitingRow } from "./WaitingRow";

/**
 * A chat and its next step. A tap opens the chat, the sheet that merges its pull request, or the
 * test it asks about; a swipe puts it aside. Give it a key that changes with the step.
 */
export function ChatStepRow({
  item: { shell, chat },
  note,
  computer,
  swipes,
}: {
  readonly item: ChatAtStep;
  /** What else waits in the chat. */
  readonly note: string | undefined;
  readonly computer: string | null;
  /** The list's. */
  readonly swipes: RowSwipes;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const { width } = useWindowDimensions();
  const card = useResolveClassNames("bg-grouped-card");
  const now = useNowMinuteMs();
  const formatTime = useMessageTimeFormatter();
  const threadRef = { environmentId: shell.environmentId, threadId: shell.id };
  const { buttons, later, error, openMerge } = useChatStepActions({
    threadRef,
    chat,
    place: "row",
  });
  const { step } = chat;
  const copy = stepCopy(step, m);
  // Nothing can be done on a computer that is off: the row only opens what is known.
  const connected = useAtomValue(connectedAtom(shell.environmentId));
  const merges =
    connected && step.kind === "merge" && chat.asideUntil === null && openMerge !== null;
  const ticket = ticketCodeOf(shell);
  const test = useChatTest(threadRef);
  const open = () => {
    if (merges) return openMerge;
    if (test === null) return () => openThread(threadRef);
    return () =>
      navigation.navigate("HarnessTest", {
        environmentId: String(shell.environmentId),
        ticket: test.test.ticket,
      });
  };

  const row = (accessibility?: ThreadSwipeAccessibility) => (
    <WaitingRow
      environmentId={shell.environmentId}
      ticket={ticket ?? shell.title}
      title={copy.title}
      broken={isLiveBroken(step)}
      whole={isLiveBroken(step)}
      detail={
        // A blocked ticket's reason often is the same batch of questions.
        [
          chat.asideUntil === null ? null : asideLabel(chat.asideUntil, now, formatTime, m),
          note !== undefined && copy.detail?.includes(note) ? null : note,
          copy.detail,
        ]
          .filter(Boolean)
          .join(" · ")
      }
      since={chat.since}
      computer={computer}
      verb={
        // It only opens, so it does not sound like the answer.
        merges
          ? gt({ context: "verb, opens the merge of a pull request" })`Look`
          : connected && test?.test.question != null
            ? (testRow(test.test, m).verb?.label ?? null)
            : step.kind === "request" && step.request === "settings"
              ? gt`Needs the Mac`
              : null
      }
      onPress={() => swipes.press(open())}
      onTouchStart={swipes.touch}
      accessibility={accessibility}
    >
      {buttons.length === 0 && error === null ? null : (
        <View className="px-4 pb-3">
          <StepButtons
            buttons={buttons.map((button) => ({
              ...button,
              onPress: () => swipes.press(button.onPress),
            }))}
            error={error}
          />
        </View>
      )}
    </WaitingRow>
  );
  // The server puts no chat aside that waits for an approval.
  if (later === null || !canSnooze(shell, { now: new Date(now).toISOString() })) return row();
  const key = `waiting:${keyOf(shell)}`;
  return (
    <ThreadSwipeable
      threadKey={key}
      resetKey={key}
      enabled={!later.disabled}
      backgroundColor={card.backgroundColor ?? "transparent"}
      fullSwipeAction="primary"
      fullSwipeWidth={width - 40}
      primaryAction={{
        accessibilityLabel: gt`Put ${{ title: ticket ?? shell.title }} aside until the morning`,
        icon: "clock",
        label: later.label,
        onPress: later.onPress,
      }}
      secondaryAction={null}
      onDelete={() => undefined}
      onSwipeableWillOpen={swipes.willOpen}
      onSwipeableClose={swipes.closed}
      threadTitle={shell.title}
    >
      {(_close, accessibility) => row(accessibility)}
    </ThreadSwipeable>
  );
}
