import { HStack, RoundedRectangle, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  activityBackgroundTint,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  padding,
} from "@expo/ui/swift-ui/modifiers";
import {
  createLiveActivity,
  type LiveActivityEnvironment,
  type LiveActivityLayout,
} from "expo-widgets";

import type { TestActivityProps } from "./testActivities";

/** One test on the lock screen and in the Dynamic Island: its code, what is done, and its bar. */
function TestProgress(
  props: TestActivityProps,
  environment: LiveActivityEnvironment,
): LiveActivityLayout {
  "widget";
  // The extension evaluates this function without the app's module scope.
  const old = environment.isStale === true;
  const dimmed = environment.isLuminanceReduced === true;
  // iOS says "dark" here in both colour schemes, so the app tells which one is on. A dimmed screen
  // changes nothing about it: iOS keeps one background for both, whichever was drawn last.
  const light = props.light;
  type Colors = Record<"code" | "text" | "soft" | "passed" | "now" | "fixing" | "open", string>;
  const inColor = (bright: boolean): Colors =>
    bright
      ? {
          code: "#2e3192",
          text: "#000000",
          soft: "#3c3c43",
          passed: "#1a7f37",
          now: "#2e3192",
          fixing: "#9a6700",
          open: "#3c3c4333",
        }
      : {
          code: "#8e91f4",
          text: "#ffffff",
          soft: "#ebebf5cc",
          passed: "#34c759",
          now: "#8e91f4",
          fixing: "#ffb900",
          open: "#ffffff40",
        };
  // Old news is not coloured, and neither is a dimmed screen.
  const inGrey = (bright: boolean): Colors => {
    const [full, half, faint] = bright
      ? ["#3c3c43", "#3c3c4380", "#3c3c4333"]
      : ["#ebebf5cc", "#ebebf580", "#ffffff33"];
    return {
      code: full!,
      text: full!,
      soft: full!,
      passed: full!,
      now: half!,
      fixing: half!,
      open: faint!,
    };
  };
  const colorsOf = (bright: boolean) => (old || dimmed ? inGrey(bright) : inColor(bright));
  const card = colorsOf(light);
  // The island is black in both colour schemes, and its code is as white as its words.
  const island = { ...colorsOf(false), ...(old || dimmed ? {} : { code: "#ffffff" }) };

  const line = (colors: Colors, right: string) => (
    <HStack spacing={10}>
      <Text
        modifiers={[
          font({ textStyle: "subheadline", design: "monospaced", weight: "semibold" }),
          foregroundStyle(colors.code),
          lineLimit(1),
          minimumScaleFactor(0.7),
          layoutPriority(1),
        ]}
      >
        {props.code}
      </Text>
      <Text
        modifiers={[
          font({ textStyle: "subheadline", weight: "semibold" }),
          foregroundStyle(colors.text),
          lineLimit(1),
          minimumScaleFactor(0.7),
        ]}
      >
        {props.words}
      </Text>
      <Spacer minLength={0} />
      <Text
        modifiers={[
          font({ textStyle: "subheadline" }),
          foregroundStyle(colors.soft),
          lineLimit(1),
          minimumScaleFactor(0.7),
          layoutPriority(1),
        ]}
      >
        {right}
      </Text>
    </HStack>
  );
  const bar = (colors: Colors, height: number) =>
    props.bar.length === 0 ? null : (
      <HStack spacing={props.bar.length > 12 ? 2 : 4} modifiers={[accessibilityHidden()]}>
        {props.bar.map((part, position) => (
          <RoundedRectangle
            // oxlint-disable-next-line react/no-array-index-key -- a block is known by its place only
            key={`${position}`}
            cornerRadius={3}
            modifiers={[frame({ height }), foregroundStyle(colors[part])]}
          />
        ))}
      </HStack>
    );
  const small = (text: string, color: string, mono: boolean) => (
    <Text
      modifiers={[
        font({ size: 13, weight: "semibold", ...(mono ? { design: "monospaced" } : {}) }),
        foregroundStyle(color),
        lineLimit(1),
        minimumScaleFactor(0.6),
      ]}
    >
      {text}
    </Text>
  );

  return {
    banner: (
      <VStack
        spacing={12}
        modifiers={[
          padding({ horizontal: 18, vertical: 16 }),
          // Without a colour of its own a dark card would keep the light one it had before.
          activityBackgroundTint(light ? "#ffffffe6" : "#1c1c1ecc"),
        ]}
      >
        {line(card, old ? props.asOf : props.beside)}
        {bar(card, 10)}
      </VStack>
    ),
    compactLeading: small(props.code, island.code, true),
    compactTrailing: small(props.progress, island[props.tone], false),
    minimal: small(props.progress, island[props.tone], false),
    expandedBottom: (
      <VStack spacing={12} modifiers={[padding({ horizontal: 8, bottom: 8 })]}>
        {line(island, old ? props.asOf : props.progress)}
        {bar(island, 8)}
      </VStack>
    ),
  };
}

export default createLiveActivity<TestActivityProps>("TestProgress", TestProgress);
