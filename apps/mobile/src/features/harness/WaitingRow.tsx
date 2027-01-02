import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import { useLargeText } from "./CardText";
import { ticketName, TicketName, useTicketTitle } from "./TicketName";

/** One thing on Waiting: whose it is, what it is, and what a tap on it does. */
export function WaitingRow(props: {
  readonly environmentId: EnvironmentId;
  /** Its code, or the name of a chat without one. */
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
  // Beside the text a long word would break in the middle.
  const large = useLargeText();
  const verbBelow = large && verb !== null;
  const ticketTitle = useTicketTitle(props.environmentId, ticket);
  return (
    <View className="bg-grouped-card" onTouchStart={props.onTouchStart}>
      <RowPressable
        {...props.accessibility}
        accessibilityRole={onPress === null ? undefined : "button"}
        accessibilityLabel={[
          ticket === null ? null : ticketName(ticket, ticketTitle),
          title,
          detail,
          computer,
          verb,
        ]
          .filter(Boolean)
          .join(", ")}
        disabled={onPress === null}
        onPress={onPress ?? undefined}
        android_ripple={{ color: ripple.backgroundColor }}
        unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
        className="bg-grouped-card"
      >
        <View className={cn("px-4 py-3", verbBelow ? "gap-1" : "flex-row items-center gap-3")}>
          <View className={cn("min-w-0 gap-0.5", !verbBelow && "flex-1")}>
            {ticket === null && computer === null && since === null ? null : (
              <View className={large ? undefined : "flex-row items-center gap-x-2"}>
                {ticket === null ? null : (
                  <TicketName
                    code={ticket}
                    title={ticketTitle}
                    className={large ? undefined : "flex-1"}
                  />
                )}
                <AppText
                  numberOfLines={1}
                  className={cn("text-xs text-foreground-muted", ticket !== null && "shrink-0")}
                >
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
                "text-sm",
                !verbBelow && "max-w-[35%] text-right",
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
