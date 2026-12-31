import { useGT } from "gt-react-native";
import type { ComponentRef, RefObject } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useLargeText } from "./CardText";
import type { useCommandsFirst } from "./useCommandsFirst";

/** The buttons below stay in reach, and something of the question in sight. */
const mostOfScreen = (fontScale: number) => (fontScale >= 1.5 ? 0.25 : 0.4);

/** What an answer lets run on the live system, each command whole and as it runs. */
export function LiveCommands({
  commands,
  first,
  scroller,
}: {
  readonly commands: ReadonlyArray<string>;
  readonly first: ReturnType<typeof useCommandsFirst>;
  /** Null in a card that scrolls as a whole. */
  readonly scroller: RefObject<ComponentRef<typeof ScrollView> | null> | null;
}) {
  const gt = useGT();
  const { fontScale, height } = useWindowDimensions();
  const large = useLargeText();
  if (commands.length === 0) return null;
  const box = "rounded-xl border border-border bg-card";
  const rows = commands.map((command, place) => (
    <View
      // oxlint-disable-next-line react/no-array-index-key -- two commands may read alike
      key={place}
      className={cn("px-3 py-2", place > 0 && "border-t border-border")}
      onLayout={(event) => first.row(place, { top: event.nativeEvent.layout.y })}
    >
      <AppText
        selectable
        className="font-mono text-xs text-foreground"
        onLayout={(event) => first.row(place, { textTop: event.nativeEvent.layout.y })}
        onTextLayout={(event) => first.row(place, { lines: event.nativeEvent.lines })}
      >
        {command}
      </AppText>
    </View>
  ));
  return (
    <View
      className="shrink gap-1.5 pb-1"
      onLayout={
        scroller === null
          ? (event) => first.list({ blockTop: event.nativeEvent.layout.y })
          : undefined
      }
    >
      <View className="flex-row items-center gap-3 px-1">
        <AppText
          accessibilityRole="header"
          className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
        >
          {gt`These commands run on the live server:`}
        </AppText>
        {
          // In large text a line is cut in two at the end of the list, which says the same.
          first.more === null || large ? null : (
            <Pressable accessibilityRole="button" hitSlop={14} onPress={first.more}>
              <AppText className="text-sm font-t3-medium text-primary-text">
                {gt`More below`}
              </AppText>
            </Pressable>
          )
        }
      </View>
      {scroller === null ? (
        <View
          className={box}
          onLayout={(event) => first.list({ listTop: event.nativeEvent.layout.y })}
        >
          {rows}
        </View>
      ) : (
        <ScrollView
          ref={scroller}
          nestedScrollEnabled
          persistentScrollbar
          scrollEventThrottle={16}
          style={{ flexGrow: 0, flexShrink: 1, maxHeight: height * mostOfScreen(fontScale) }}
          className={box}
          onLayout={(event) => first.list({ height: event.nativeEvent.layout.height })}
          onScroll={(event) => first.list({ offset: event.nativeEvent.contentOffset.y })}
        >
          {rows}
        </ScrollView>
      )}
      {first.isWhole ? null : (
        <AppText accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
          {gt`They can't be shown whole, so they can't be allowed.`}
        </AppText>
      )}
    </View>
  );
}
