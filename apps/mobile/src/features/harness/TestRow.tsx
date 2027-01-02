import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { TestRowCard } from "@t3tools/client-runtime/harness/test-card";
import type { TestAt } from "@t3tools/client-runtime/harness/tests";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { RelativeTime } from "../../components/RelativeTime";
import { cn } from "../../lib/cn";
import { computersAtom, testsAtom } from "../../state/harness";
import { CheckBar } from "./CheckBar";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { TONE_TEXT } from "./testTones";
import { useTicketChat } from "./useTicketChat";

/**
 * One ticket's newest test. A tap opens it, or its chat when all that is left stands there; faded
 * while its computer is away.
 */
export function TestRow({
  at: { environmentId, test },
  card,
  onTicket = false,
  heading,
}: {
  readonly at: TestAt;
  readonly card: TestRowCard;
  /** Its ticket's page says the code and the computer itself, and has the way to the chat. */
  readonly onTicket?: boolean;
  /** What stands over the list already. */
  readonly heading?: string;
}) {
  const navigation = useNavigation();
  const computers = useAtomValue(computersAtom);
  const old = useAtomValue(testsAtom, (all) => all.old.has(environmentId));
  const computer =
    computers.length > 1
      ? computers.find((candidate) => candidate.environmentId === environmentId)?.name
      : undefined;
  const { bar, group, newer, reason, state, tally, title } = card;
  const openThread = useOpenThread();
  const threadId = useTicketChat(environmentId, test.ticket);
  const toChat = card.verb?.opens === "chat" && !onTicket ? threadId : null;
  const verb = card.verb?.opens === "chat" && toChat === null ? null : card.verb;
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[test.ticket, title, newer, state.text, reason?.text, computer]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={verb?.label}
      onPress={() =>
        toChat === null
          ? navigation.navigate("HarnessTest", {
              environmentId: String(environmentId),
              ticket: test.ticket,
            })
          : openThread({ environmentId: String(environmentId), threadId: toChat })
      }
      className={cn("gap-1.5 bg-grouped-card px-4 py-3", old && "opacity-50")}
    >
      {onTicket ? null : (
        <View className="flex-row items-center gap-2">
          <AppText className="font-mono text-xs text-primary-text">{test.ticket}</AppText>
          <AppText
            numberOfLines={1}
            className="min-w-0 flex-1 text-right text-xs text-foreground-muted"
          >
            {computer}
          </AppText>
          <AppText className="text-xs text-foreground-muted">
            <RelativeTime timestamp={test.updatedAt} />
          </AppText>
        </View>
      )}
      <AppText
        className={cn(
          "text-base",
          group === "broken" || group === "halted"
            ? "text-danger-foreground"
            : newer === null
              ? "text-foreground"
              : "text-foreground-muted",
        )}
      >
        {title ?? newer}
      </AppText>
      {reason === null ? null : (
        <AppText numberOfLines={3} className={cn("text-sm", TONE_TEXT[reason.tone])}>
          {reason.text}
        </AppText>
      )}
      {group === "done" || bar.length === 0 ? null : <CheckBar bar={bar} />}
      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <AppText className={cn("grow text-sm font-t3-medium", TONE_TEXT[state.tone])}>
          {state.text === heading ? null : state.text}
          {group === "done" && tally !== null ? (
            <AppText className="text-xs font-normal text-foreground-muted">{` · ${tally}`}</AppText>
          ) : null}
        </AppText>
        {verb === null ? null : (
          <AppText
            className={cn(
              "text-sm text-primary-text",
              verb.kind === "main" ? "font-t3-bold" : "font-t3-medium",
            )}
          >
            {verb.label}
          </AppText>
        )}
      </View>
    </RowPressable>
  );
}
