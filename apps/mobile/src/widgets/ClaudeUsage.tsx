import { HStack, ProgressView, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  containerBackground,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  privacySensitive,
  progressViewStyle,
  scaleEffect,
  tint,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { ClaudeUsageData, WidgetProps } from "./widgetTimelines";

/** How much of its limit each of two Claude accounts has used. */
function ClaudeUsage(props: WidgetProps | undefined, environment: WidgetEnvironment) {
  "widget";
  // The extension evaluates this function without the app's module scope.
  type Foreground = Parameters<typeof foregroundStyle>[0];
  const data = props?.data ? (JSON.parse(props.data) as ClaudeUsageData) : null;
  const light = environment.colorScheme !== "dark";
  // Old news is not coloured, and a tinted home screen draws only how strong a colour is.
  const plain = data?.stale === true || environment.widgetRenderingMode !== "fullColor";
  const primary: Foreground = {
    type: "hierarchical",
    style: data?.stale ? "secondary" : "primary",
  };
  const secondary: Foreground = plain
    ? { type: "hierarchical", style: "secondary" }
    : light
      ? "#3c3c43"
      : "#ebebf5cc";
  return (
    <VStack
      alignment="leading"
      spacing={0}
      modifiers={[
        containerBackground(light ? "#ffffff" : "#1c1c1e", "widget"),
        frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }),
        dynamicTypeSize({ max: "xLarge" }),
        ...(data ? [widgetURL(data.url)] : []),
      ]}
    >
      <Text
        modifiers={[
          font({ textStyle: "subheadline" }),
          foregroundStyle(secondary),
          lineLimit(2),
          minimumScaleFactor(0.8),
        ]}
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- shown before the app could give a translated text */}
        {data === null ? "Open Resolver once" : data.title}
      </Text>
      {data === null || data.note === null ? null : (
        <Text
          modifiers={[
            font({ textStyle: "footnote" }),
            foregroundStyle(secondary),
            lineLimit(2),
            minimumScaleFactor(0.8),
            privacySensitive(),
          ]}
        >
          {data.note}
        </Text>
      )}
      <Spacer minLength={0} />
      <VStack spacing={12}>
        {(data?.accounts ?? []).map((account) => (
          <VStack
            key={account.label}
            spacing={5}
            modifiers={[accessibilityElement("combine"), privacySensitive()]}
          >
            <HStack spacing={4}>
              <Text
                modifiers={[
                  font({ textStyle: "subheadline", weight: "semibold" }),
                  foregroundStyle(primary),
                  lineLimit(1),
                ]}
              >
                {account.label}
              </Text>
              <Spacer minLength={0} />
              <Text
                modifiers={[
                  font({ textStyle: "subheadline" }),
                  foregroundStyle(primary),
                  lineLimit(1),
                  layoutPriority(1),
                ]}
              >
                {account.value}
              </Text>
            </HStack>
            <ProgressView
              value={(account.percent ?? 0) / 100}
              modifiers={[
                progressViewStyle("linear"),
                // iOS draws it 4 points high.
                scaleEffect({ x: 1, y: 1.5 }),
                frame({ height: 6 }),
                tint(plain ? primary : light ? "#2e3192" : "#8e91f4"),
              ]}
            />
          </VStack>
        ))}
      </VStack>
    </VStack>
  );
}

export default createWidget<WidgetProps>("ClaudeUsage", ClaudeUsage);
