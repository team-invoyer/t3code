import type { ReactNode } from "react";
import {
  Platform,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { useResolveClassNames } from "uniwind";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { RowPressable } from "../../components/ui/RowPressable";
import { RelativeTime } from "../../components/RelativeTime";
import { cn } from "../../lib/cn";

/** One thing on Waiting: whose it is, what it is, and what a tap on it does. */
export function WaitingRow(props: {
  readonly ticket: string | null;
  readonly title: string;
  readonly detail: string | null;
  /** For a text that can be read nowhere else. */
  readonly whole?: boolean;
  /** Its live check failed. */
  readonly broken?: boolean;
  readonly since: string | null;
  /** Left out while there is only one. */
  readonly computer: string | null;
  /** What a tap does, or why there is none; an arrow when it only opens the chat. */
  readonly verb: string | null;
  readonly onPress: (() => void) | null;
  /** Also for a touch on the buttons below. */
  readonly onTouchStart?: () => void;
  readonly accessibility?: {
    readonly accessibilityActions: ReadonlyArray<AccessibilityActionInfo>;
    readonly onAccessibilityAction: (event: AccessibilityActionEvent) => void;
  };
  readonly children?: ReactNode;
}) {
  const ripple = useResolveClassNames("bg-subtle-strong");
  const { ticket, title, detail, since, computer, verb, onPress } = props;
  return (
    <View className="bg-grouped-card" onTouchStart={props.onTouchStart}>
      <RowPressable
        {...props.accessibility}
        accessibilityRole={onPress === null ? undefined : "button"}
        accessibilityLabel={[ticket, title, detail, computer, verb].filter(Boolean).join(", ")}
        disabled={onPress === null}
        onPress={onPress ?? undefined}
        android_ripple={{ color: ripple.backgroundColor }}
        unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
        className="bg-grouped-card"
      >
        <View className="flex-row items-center gap-3 px-4 py-3">
          <View className="min-w-0 flex-1 gap-0.5">
            {ticket === null && computer === null && since === null ? null : (
              <View className="flex-row flex-wrap items-center gap-x-2">
                {ticket === null ? null : (
                  <AppText numberOfLines={1} className="shrink font-mono text-xs text-primary-text">
                    {ticket}
                  </AppText>
                )}
                <AppText numberOfLines={1} className="shrink text-xs text-foreground-muted">
                  {computer}
                  {computer !== null && since !== null ? " · " : null}
                  {since === null ? null : <RelativeTime timestamp={since} />}
                </AppText>
              </View>
            )}
            <AppText
              className={cn(
                "text-base font-t3-medium",
                props.broken ? "text-danger-foreground" : "text-foreground",
              )}
            >
              {title}
            </AppText>
            {detail === null || detail === "" ? null : (
              <AppText
                numberOfLines={props.whole ? undefined : 2}
                className="text-sm text-foreground-secondary"
              >
                {detail}
              </AppText>
            )}
          </View>
          {verb !== null ? (
            <AppText
              className={cn(
                "max-w-[35%] text-right text-sm",
                onPress === null ? "text-foreground-muted" : "font-t3-medium text-primary-text",
              )}
            >
              {verb}
            </AppText>
          ) : onPress === null ? null : (
            <SymbolView
              name="chevron.right"
              size={16}
              tintColorClassName="accent-chevron"
              type="monochrome"
              weight="semibold"
            />
          )}
        </View>
      </RowPressable>
      {props.children}
    </View>
  );
}
