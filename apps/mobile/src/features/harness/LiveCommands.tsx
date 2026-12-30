import { approvalTextParts } from "@t3tools/client-runtime/state/thread-requests";
import { useGT } from "gt-react-native";
import type { ComponentRef, RefObject } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { ApprovalTextParts } from "../threads/PendingApprovalCard";
import { COMMANDS_SHOWN, type useCommandsFirst } from "./useCommandsFirst";

/** The buttons below stay in reach, and something of the test in sight. */
const mostOfScreen = (fontScale: number) => (fontScale >= 1.5 ? 0.25 : 0.4);

const TEXT = "font-mono text-xs text-foreground";

/** A character that a screen would not draw is named, as in every approval. */
function wholeOf(command: string) {
  const { hiddenLength, parts, tail } = approvalTextParts(command);
  return hiddenLength === 0 ? parts : [...parts, { text: " … " }, ...tail];
}

/** What "Put it live" lets run on the live system, each command as it runs. */
export function LiveCommands({
  commands,
  first: { drawn, open, show },
  list,
}: {
  readonly commands: ReadonlyArray<string>;
  readonly first: ReturnType<typeof useCommandsFirst>;
  readonly list: RefObject<ComponentRef<typeof ScrollView> | null>;
}) {
  const gt = useGT();
  const { fontScale, height } = useWindowDimensions();
  if (commands.length === 0) return null;
  return (
    <View className="gap-1.5 pb-1">
      <AppText accessibilityRole="header" className="px-1 text-sm font-t3-medium text-foreground">
        {gt`These commands run on the live server:`}
      </AppText>
      <ScrollView
        ref={list}
        nestedScrollEnabled
        scrollEventThrottle={16}
        style={{ flexGrow: 0, maxHeight: height * mostOfScreen(fontScale) }}
        className="rounded-xl border border-border bg-card"
        onLayout={(event) => drawn({ height: event.nativeEvent.layout.height })}
        onContentSizeChange={(_, content) => drawn({ content })}
        onScroll={(event) => drawn({ offset: event.nativeEvent.contentOffset.y })}
      >
        {commands
          .map((command, place) => ({ command, place }))
          .slice(0, open ? commands.length : COMMANDS_SHOWN)
          .map(({ command, place }) => (
            <View key={place} className={cn("px-3 py-2", place > 0 && "border-t border-border")}>
              <ApprovalTextParts parts={wholeOf(command)} className={TEXT} />
            </View>
          ))}
      </ScrollView>
      {open ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={show}
          className="min-h-11 justify-center px-1"
        >
          <AppText className="text-sm font-t3-medium text-primary-text">
            {gt`Show all ${{ count: commands.length }} commands`}
          </AppText>
        </Pressable>
      )}
    </View>
  );
}
