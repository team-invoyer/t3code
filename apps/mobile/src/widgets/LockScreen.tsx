import { HStack, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  containerBackground,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  opacity,
  padding,
  strokeBorder,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { LockScreenData, WidgetProps } from "./widgetTimelines";

/** Beside the clock of a locked phone: what waits as a ring, or the next steps in three lines. */
function LockScreen(props: WidgetProps | undefined, environment: WidgetEnvironment) {
  "widget";
  // The extension evaluates this function without the app's module scope.
  const data = props?.data ? (JSON.parse(props.data) as LockScreenData) : null;
  const root = [
    containerBackground("clear", "widget"),
    dynamicTypeSize({ max: "xLarge" }),
    ...(data ? [widgetURL(data.url)] : []),
  ];
  const faded = opacity(data?.stale ? 0.6 : 1);

  if (environment.widgetFamily === "accessoryCircular") {
    return (
      <VStack
        modifiers={[
          ...root,
          frame({ maxWidth: Infinity, maxHeight: Infinity }),
          strokeBorder({
            content: { type: "hierarchical", style: data?.stale ? "secondary" : "primary" },
            shape: "circle",
            style: { lineWidth: 3 },
          }),
        ]}
      >
        <VStack spacing={-1} modifiers={[padding({ horizontal: 8 })]}>
          <Text
            modifiers={[
              font({ size: 21, weight: "semibold" }),
              lineLimit(1),
              minimumScaleFactor(0.6),
              faded,
            ]}
          >
            {data?.count ?? "–"}
          </Text>
          <Text
            modifiers={[font({ size: 9, weight: "medium" }), lineLimit(1), minimumScaleFactor(0.5)]}
          >
            {data?.label ?? "Resolver"}
          </Text>
        </VStack>
      </VStack>
    );
  }

  // The codes are monospaced, so equally long ones make a column at every text size.
  const width = Math.max(0, ...(data?.rows ?? []).map((row) => row.code.length));
  const notes = data?.notes ?? ["Open Resolver once"];
  return (
    <VStack
      alignment="leading"
      spacing={2}
      modifiers={[...root, frame({ maxWidth: Infinity, alignment: "leading" })]}
    >
      {(data?.rows ?? []).map((row, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- two chats without a ticket read the same
        <HStack key={`${index}`} spacing={6} modifiers={[faded]}>
          <Text
            modifiers={[
              font({
                textStyle: "caption",
                design: "monospaced",
                weight: row.waits ? "semibold" : "regular",
              }),
              lineLimit(1),
              minimumScaleFactor(0.7),
              layoutPriority(1),
            ]}
          >
            {row.code.padEnd(width, "\u00a0")}
          </Text>
          <Text
            modifiers={[
              font({ textStyle: "caption", weight: row.waits ? "semibold" : "regular" }),
              lineLimit(1),
              minimumScaleFactor(0.7),
            ]}
          >
            {row.words}
          </Text>
          <Spacer minLength={0} />
        </HStack>
      ))}
      {notes.map((note) => (
        <Text
          key={note}
          modifiers={[
            font({ textStyle: "caption" }),
            foregroundStyle({
              type: "hierarchical",
              style: data?.rows.length ? "secondary" : "primary",
            }),
            lineLimit(1),
            minimumScaleFactor(0.7),
          ]}
        >
          {note}
        </Text>
      ))}
    </VStack>
  );
}

export default createWidget<WidgetProps>("LockScreen", LockScreen);
