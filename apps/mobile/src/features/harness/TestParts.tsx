import { startedAgo, type TestCard } from "@t3tools/client-runtime/harness/test-card";
import type { HarnessTestCheck } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import { Fragment, type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { TONE_DOT, TONE_TEXT } from "./testTones";

/** What the owner should know beside their answer: a title with its dot, and one sentence. */
export function TestNotice({
  title,
  detail,
  tone,
}: Pick<NonNullable<TestCard["liveStep"]>, "title" | "detail" | "tone">) {
  return (
    <View accessible className="flex-row gap-2.5 p-1">
      <View className="h-5 justify-center">
        <View className={cn("size-2 rounded-full", TONE_DOT[tone])} />
      </View>
      <View className="min-w-0 flex-1">
        <AppText className="text-sm font-t3-medium text-foreground">{title}</AppText>
        {detail === null ? null : (
          <AppText className="text-xs text-foreground-secondary">{detail}</AppText>
        )}
      </View>
    </View>
  );
}

/** What the owner does and must see, one line under the other. */
export function OwnersLines({ lines }: Pick<NonNullable<TestCard["check"]>, "lines">) {
  return (
    <View>
      {lines.map((line) => (
        <View key={line.number} accessible className="gap-0.5 border-t border-border py-2.5">
          <AppText className="text-base font-t3-medium text-foreground">
            {`${line.number}. ${line.do}`}
          </AppText>
          <AppText className="text-xs text-foreground-secondary">{line.see}</AppText>
        </View>
      ))}
    </View>
  );
}

/** What stands under the headline while the agent tests, and once the owner answered. */
export function About({ about }: Pick<TestCard, "about">) {
  return (
    <AppText className="text-xs text-foreground-secondary">
      {about.map((words, place) => (
        <Fragment key={typeof words === "string" ? words : Object.keys(words)[0]}>
          {place === 0 ? null : " · "}
          {typeof words === "string" ? (
            words
          ) : "saidAt" in words ? (
            <RelativeTime timestamp={words.saidAt} />
          ) : (
            <RelativeTime timestamp={words.startedAt} sentence={startedAgo} />
          )}
        </Fragment>
      ))}
    </AppText>
  );
}

/** How the security review ended. What is still open lists on a tap: how bad, and what. */
export function Security({
  security: { open, quiet, text, tone },
}: {
  readonly security: NonNullable<TestCard["security"]>;
}) {
  const [shown, setShown] = useState(false);
  const words = (
    <AppText
      className={cn(
        "min-w-0 shrink text-sm",
        tone === "plain" ? "text-foreground" : cn("font-t3-medium", TONE_TEXT[tone]),
      )}
    >
      {text}
    </AppText>
  );
  return (
    <View className="gap-1">
      {open.length === 0 ? (
        words
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: shown }}
          accessibilityLabel={text}
          onPress={() => setShown(!shown)}
          className="min-h-11 flex-row items-center gap-2"
        >
          {words}
          <SymbolView
            name={shown ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        </Pressable>
      )}
      {shown
        ? open.map(({ severity, title }) => (
            <AppText
              key={`${severity} ${title}`}
              selectable
              className="pb-1 text-sm text-foreground"
            >
              {severity === "" ? null : (
                <AppText className={cn("text-sm font-t3-medium", TONE_TEXT.bad)}>
                  {`${severity}  `}
                </AppText>
              )}
              {title}
            </AppText>
          ))
        : null}
      {quiet === null ? null : (
        <AppText className="text-xs text-foreground-secondary">{quiet}</AppText>
      )}
    </View>
  );
}

/** Texts under one small title. */
export function Remarks(props: TestCard["remarks"][number]) {
  return (
    <View className="gap-1">
      <AppText className="text-xs text-foreground-muted">{props.title}</AppText>
      {props.texts.map((text) => (
        <AppText key={text} selectable className="text-sm text-foreground">
          {text}
        </AppText>
      ))}
    </View>
  );
}

function CheckMark({ state }: Pick<HarnessTestCheck, "state">): ReactNode {
  switch (state) {
    case "passed":
      return (
        <SymbolView
          name="checkmark"
          size={14}
          tintColorClassName="accent-adaptive-emerald-600-400"
          type="monochrome"
          weight="semibold"
        />
      );
    case "testing":
      return <View className="size-2.5 rounded-full bg-primary" />;
    case "fixing":
      return <View className="size-2.5 rounded-full bg-warning-foreground" />;
    case "waiting":
      return <View className="size-2.5 rounded-full border border-input-border" />;
  }
}

/** What the agent checks, while it still does. */
export function Checks({ checks }: { readonly checks: NonNullable<TestCard["checks"]> }) {
  const gt = useGT();
  const words: Record<HarnessTestCheck["state"], string> = {
    passed: gt({ context: "state of one check of a test" })`Passed`,
    testing: gt({ context: "state of one check of a test" })`Being tested`,
    fixing: gt({ context: "state of one check of a test" })`Being fixed`,
    waiting: gt({ context: "state of one check of a test" })`Not tested yet`,
  };
  return (
    <View>
      {checks.map(({ n, title, state, note }) => {
        const now = state === "testing" || state === "fixing";
        return (
          <View
            key={n}
            accessible
            accessibilityLabel={[title, words[state], note].filter(Boolean).join(", ")}
            className="flex-row gap-2.5 border-t border-border py-2.5"
          >
            <View className="h-6 w-4 items-center justify-center">
              <CheckMark state={state} />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <AppText
                className={cn(
                  "text-base",
                  state === "waiting" ? "text-foreground-muted" : "text-foreground",
                  now && "font-t3-medium",
                )}
              >
                {title}
              </AppText>
              {note === null ? null : (
                <AppText
                  className={cn(
                    "text-sm",
                    state === "fixing" ? "text-warning-foreground" : "text-foreground-secondary",
                  )}
                >
                  {note}
                </AppText>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}
