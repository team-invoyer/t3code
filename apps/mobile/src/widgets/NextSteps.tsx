import { Divider, HStack, Link, RoundedRectangle, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  buttonStyle,
  containerBackground,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  kerning,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  privacySensitive,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { NextStepsData, WidgetProps } from "./widgetTimelines";

/** What waits for the owner and what is at work: a count, three rows with bars, or four with titles. */
function NextSteps(props: WidgetProps | undefined, environment: WidgetEnvironment) {
  "widget";
  // The extension evaluates this function without the app's module scope.
  type Row = NextStepsData["rows"][number];
  type Foreground = Parameters<typeof foregroundStyle>[0];
  const data = props?.data ? (JSON.parse(props.data) as NextStepsData) : null;
  const family = environment.widgetFamily;
  const light = environment.colorScheme !== "dark";
  // Old news is not coloured, and a tinted home screen draws only how strong a colour is.
  const plain = data?.stale === true || environment.widgetRenderingMode !== "fullColor";
  const strength = (style: "primary" | "secondary" | "tertiary" | "quaternary"): Foreground => ({
    type: "hierarchical",
    style,
  });
  const primary = strength(data?.stale ? "secondary" : "primary");
  const secondary: Foreground = plain ? strength("secondary") : light ? "#3c3c43" : "#ebebf5cc";
  const accent: Foreground = plain ? primary : light ? "#2e3192" : "#8e91f4";
  const colors: Record<"passed" | "now" | "fixing" | "open", Foreground> = plain
    ? {
        passed: primary,
        now: strength(data?.stale ? "tertiary" : "secondary"),
        fixing: strength(data?.stale ? "tertiary" : "secondary"),
        open: strength("quaternary"),
      }
    : light
      ? { passed: "#1a7f37", now: "#2e3192", fixing: "#9a6700", open: "#e3e3e8" }
      : { passed: "#34c759", now: "#8e91f4", fixing: "#ffb900", open: "#ffffff40" };
  const wordsOf = (row: Row) =>
    foregroundStyle(row.broken && !plain ? (light ? "#c10007" : "#ff6467") : primary);
  const oneLine = [lineLimit(1), minimumScaleFactor(0.7)];
  const root = [
    containerBackground(light ? "#ffffff" : "#1c1c1e", "widget"),
    frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }),
    dynamicTypeSize({ max: "xLarge" }),
  ];

  if (data === null) {
    return (
      <VStack alignment="leading" modifiers={root}>
        <Text modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(secondary)]}>
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- shown before the app could give a translated text */}
          Open Resolver once
        </Text>
      </VStack>
    );
  }

  // Beside "?" the text names the computers that are missing.
  const namesComputer = data.count === "?";
  // The codes are monospaced, so equally long ones make a column at every text size.
  const width = Math.max(8, ...data.rows.map((row) => row.code.length));
  const code = (row: Row) => (
    <Text
      modifiers={[
        font({ textStyle: "footnote", design: "monospaced", weight: "semibold" }),
        foregroundStyle(accent),
        ...oneLine,
        layoutPriority(2),
      ]}
    >
      {row.code.padEnd(width, "\u00a0")}
    </Text>
  );
  const note = (text: string | null, lines: number) =>
    text === null ? null : (
      <Text
        modifiers={[
          font({ textStyle: "footnote" }),
          foregroundStyle(secondary),
          lineLimit(lines),
          minimumScaleFactor(0.8),
          privacySensitive(),
        ]}
      >
        {text}
      </Text>
    );

  if (family === "systemSmall") {
    const next = data.rows[0];
    // The whole widget is one link: the chat it shows, unless more of them wait.
    const url = data.count === "1" && next?.waits ? next.url : data.url;
    return (
      <VStack alignment="leading" spacing={0} modifiers={[...root, widgetURL(url)]}>
        <Text
          modifiers={[
            font({ size: 40, weight: "semibold" }),
            kerning(-0.8),
            foregroundStyle(primary),
            lineLimit(1),
          ]}
        >
          {data.count}
        </Text>
        <Text
          modifiers={[
            font({ textStyle: "subheadline" }),
            foregroundStyle(secondary),
            lineLimit(namesComputer ? 3 : 1),
            minimumScaleFactor(0.8),
            privacySensitive(namesComputer),
          ]}
        >
          {data.label}
        </Text>
        {note(data.short, 2)}
        <Spacer minLength={0} />
        {next ? (
          <VStack alignment="leading" spacing={0}>
            {code(next)}
            <Text
              modifiers={[
                font({ textStyle: "subheadline", weight: next.waits ? "semibold" : "regular" }),
                wordsOf(next),
                ...oneLine,
              ]}
            >
              {next.brief}
            </Text>
          </VStack>
        ) : null}
      </VStack>
    );
  }

  /** Holds the place of a row that is not there, so that few rows stand like the first of many. */
  const noRow = (index: number) => (
    <Text
      key={`free ${index}`}
      modifiers={[font({ textStyle: "subheadline" }), accessibilityHidden()]}
    >
      {" "}
    </Text>
  );
  const linked = (row: Row, content: React.JSX.Element) => (
    <Link key={row.url} destination={row.url} modifiers={[buttonStyle("plain")]}>
      {content}
    </Link>
  );
  const heading = (textStyle: "headline" | "title3") => (
    <Text
      modifiers={[
        font({ textStyle, weight: "semibold" }),
        foregroundStyle(primary),
        lineLimit(2),
        minimumScaleFactor(0.8),
        privacySensitive(namesComputer),
      ]}
    >
      {data.heading}
    </Text>
  );

  if (family === "systemMedium") {
    return (
      <VStack alignment="leading" spacing={0} modifiers={[...root, widgetURL(data.url)]}>
        {data.rows.length === 0 ? heading("headline") : null}
        {data.rows.slice(0, 3).flatMap((row) => [
          linked(
            row,
            <HStack spacing={14}>
              {code(row)}
              <Text
                modifiers={[
                  font({ textStyle: "subheadline", weight: row.waits ? "semibold" : "regular" }),
                  wordsOf(row),
                  ...oneLine,
                  layoutPriority(1),
                ]}
              >
                {row.words}
              </Text>
              <Spacer minLength={0} />
              {row.bar === null ? null : (
                <HStack spacing={3} modifiers={[frame({ width: 96 }), accessibilityHidden()]}>
                  {row.bar.map((part, position) => (
                    <RoundedRectangle
                      // oxlint-disable-next-line react/no-array-index-key -- a block is known by its place only
                      key={`${position}`}
                      cornerRadius={2}
                      modifiers={[frame({ height: 8 }), foregroundStyle(colors[part])]}
                    />
                  ))}
                </HStack>
              )}
            </HStack>,
          ),
          <Spacer key={`after ${row.url}`} minLength={0} />,
        ])}
        {Array.from({ length: 3 - Math.max(1, Math.min(3, data.rows.length)) }, (_, index) => [
          noRow(index),
          <Spacer key={`after ${index}`} minLength={0} />,
        ])}
        {data.rows.length === 0 ? <Spacer minLength={0} /> : null}
        {note(data.rows.length === 0 ? data.note : data.foot, 2) ?? noRow(3)}
      </VStack>
    );
  }

  return (
    <VStack alignment="leading" spacing={0} modifiers={[...root, widgetURL(data.url)]}>
      {heading("title3")}
      <Spacer minLength={0} modifiers={[frame({ height: 10 })]} />
      {data.rows.flatMap((row) => [
        <Divider key={`above ${row.url}`} />,
        linked(
          row,
          <HStack spacing={14} modifiers={[frame({ maxHeight: Infinity })]}>
            {code(row)}
            <VStack alignment="leading" spacing={0} modifiers={[layoutPriority(1)]}>
              <Text
                modifiers={[
                  font({ textStyle: "subheadline", weight: row.waits ? "semibold" : "regular" }),
                  wordsOf(row),
                  ...oneLine,
                ]}
              >
                {row.full}
              </Text>
              {row.title === "" ? null : (
                <Text
                  modifiers={[
                    font({ textStyle: "footnote" }),
                    foregroundStyle(secondary),
                    lineLimit(1),
                    privacySensitive(),
                  ]}
                >
                  {row.title}
                </Text>
              )}
            </VStack>
            <Spacer minLength={0} />
            {row.progress !== null && row.tone !== null ? (
              <Text
                modifiers={[
                  font({ textStyle: "footnote", weight: "semibold" }),
                  foregroundStyle(plain ? primary : colors[row.tone]),
                  lineLimit(1),
                  layoutPriority(2),
                ]}
              >
                {row.progress}
              </Text>
            ) : row.computer === null ? null : (
              <Text
                modifiers={[
                  font({ textStyle: "footnote" }),
                  foregroundStyle(secondary),
                  lineLimit(1),
                  layoutPriority(2),
                  privacySensitive(),
                ]}
              >
                {row.computer.length > 14 ? `${row.computer.slice(0, 13)}…` : row.computer}
              </Text>
            )}
          </HStack>,
        ),
      ])}
      {Array.from({ length: Math.max(0, 4 - data.rows.length) }, (_, index) => (
        <HStack key={`free ${index}`} modifiers={[frame({ maxHeight: Infinity })]}>
          {noRow(index)}
        </HStack>
      ))}
      {note(data.note, 2)}
    </VStack>
  );
}

export default createWidget<WidgetProps>("NextSteps", NextSteps);
