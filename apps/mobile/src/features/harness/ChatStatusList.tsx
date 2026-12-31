import { useAtomValue } from "@effect/atom-react";
import { hasOwnCard } from "@t3tools/client-runtime/harness/next-steps";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ScrollView, View } from "react-native";
import Animated, {
  type DerivedValue,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";

import { chatStepAtom } from "../../state/harness";
import { setStatusFolded, statusFoldedAtom, statusOfChatAtom } from "../../state/harnessStatus";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { StatusHead } from "./StatusHead";
import { useLargeText } from "./CardText";
import { StatusRows } from "./StatusRows";

/** One row to scroll in, however little room the cards leave. */
const LEAST_HEIGHT = 60;
const MOST_OF_ROOM = 0.42;
/** What floats above the panels: how long the chat has worked, or what waits in it. */
const FLOATING_HEIGHT = 48;

/** What this chat's sub-sessions do, under its next step. It folds while the owner reads. */
export function ChatStatusList({
  threadRef,
  maxHeight,
  panelsHeight,
}: {
  readonly threadRef: ScopedThreadRef;
  /** The room above the message box, also while the keyboard takes some of it. */
  readonly maxHeight: DerivedValue<number>;
  /** What this list and everything else above the message box take of it. */
  readonly panelsHeight: SharedValue<number>;
}) {
  const openThread = useOpenThread();
  const key = threadKey(threadRef);
  const list = useAtomValue(statusOfChatAtom(threadRef));
  // A question or an approval of the chat itself needs the room.
  const ownCard = useAtomValue(
    chatStepAtom(key),
    (chat) =>
      chat?.step.kind === "request" && chat.step.from === undefined && hasOwnCard(chat.step),
  );
  // An open list would leave nothing of the conversation.
  const largeText = useLargeText();
  const onlyMerged = list !== null && list.rows.every(({ state }) => state === "merged");
  const folded = useAtomValue(statusFoldedAtom(key)) ?? (ownCard || largeText || onlyMerged);
  const setFolded = (fold: boolean) => setStatusFolded(key, fold);
  const headHeight = useSharedValue(0);
  const rowsHeight = useSharedValue(0);
  // The cards of the sub-sessions come first; the conversation keeps more than half without them.
  const heightStyle = useAnimatedStyle(() => {
    const others = Math.max(0, panelsHeight.value - headHeight.value - rowsHeight.value);
    const left = maxHeight.value - FLOATING_HEIGHT - others - headHeight.value;
    return {
      maxHeight: Math.max(LEAST_HEIGHT, Math.min(maxHeight.value * MOST_OF_ROOM, left)),
    };
  });
  if (list === null || list.rows.length === 0) return null;
  return (
    <View className="mx-3 mb-2 overflow-hidden rounded-2xl border border-border bg-card">
      <View onLayout={(event) => headHeight.set(event.nativeEvent.layout.height)}>
        <StatusHead
          rows={list.rows}
          folded={folded}
          brief={largeText}
          onToggle={() => setFolded(!folded)}
          className="px-3.5"
        />
      </View>
      {folded ? null : (
        <Animated.View
          style={heightStyle}
          onLayout={(event) => rowsHeight.set(event.nativeEvent.layout.height)}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            style={{ flexShrink: 1 }}
          >
            <StatusRows
              rows={list.rows}
              cardsBelow
              showsMerged={onlyMerged}
              onPress={(row) => {
                // Its card stands right below, and needs the room.
                if (row.card !== null) setFolded(true);
                else openThread(row.threadRef);
              }}
            />
          </ScrollView>
        </Animated.View>
      )}
    </View>
  );
}
