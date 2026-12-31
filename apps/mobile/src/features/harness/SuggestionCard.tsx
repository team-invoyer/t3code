import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { SessionCard, Suggestion } from "@t3tools/client-runtime/harness/waiting-items";
import type { HarnessCardAction } from "@t3tools/contracts/harnessWaiting";
import { useGT, useMessages } from "gt-react-native";
import { Platform, View } from "react-native";
import { useResolveClassNames } from "uniwind";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RowPressable } from "../../components/ui/RowPressable";
import { useNowMinuteMs } from "../../lib/clock";
import { cardsAtom, connectedAtom, harnessCommands } from "../../state/harness";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { asideLabel } from "./asideLabel";
import { useSuggestion } from "./useSuggestion";
import { WholeText } from "./WholeText";

/** What became of a Start that did not get through. */
export function useTrouble({ unconfirmedAt, started }: SessionCard): string | null {
  const gt = useGT();
  if (unconfirmedAt !== null) {
    return gt`Invoyer did not confirm the last write. Check Invoyer first.`;
  }
  return started === undefined
    ? null
    : gt`${{ code: started.code }} is made, but its chat did not open.`;
}

/** What Start makes, and where. The chat that suggested it knows its project and its ticket. */
export function usePlace(
  { ticketCode, proposal }: SessionCard,
  computer: string | null,
  inChat = false,
): string {
  const gt = useGT();
  return [
    inChat ? null : proposal.project?.name,
    proposal.place === "ticket"
      ? gt`part of ${{ code: ticketCode }}`
      : inChat
        ? gt`new ticket`
        : gt`from ${{ code: ticketCode }} · new ticket`,
    computer === null ? null : gt`on ${{ computer }}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The three answers. Start is the quiet button: a screen's loud one is the owner's next step. */
export function SuggestionAnswers(props: {
  readonly suggestion: Pick<Suggestion, "card" | "state">;
  readonly running: HarnessCardAction | null;
  readonly act: ((action: HarnessCardAction) => void) | null;
  readonly onOpenTicket: (code: string) => void;
}) {
  const gt = useGT();
  const { card, state } = props.suggestion;
  const { started } = card;
  const answer = (action: HarnessCardAction) => ({
    size: "narrow" as const,
    loading: props.running === action,
    disabled: props.act === null && props.running !== action,
    answers: card.seen,
    onPress: () => props.act?.(action),
  });
  return (
    // None is narrower than its word, so large text goes on in a second line.
    <View className="w-full max-w-md flex-row flex-wrap gap-2">
      {started === undefined ? (
        <Button
          {...answer("accept")}
          tone="quiet"
          label={gt({ context: "verb, start a suggested session" })`Start`}
        />
      ) : (
        <Button
          size="narrow"
          tone="quiet"
          label={gt`Open ticket`}
          onPress={() => props.onOpenTicket(started.code)}
        />
      )}
      {state === "open" ? <Button {...answer("later")} label={gt`Later`} /> : null}
      <Button {...answer("dismiss")} tone="muted" label={gt`Dismiss`} />
    </View>
  );
}

/** A session an agent suggested. A tap on its text opens all that Start hands over. */
export function SuggestionCard({
  suggestion,
  computer,
  inChat = false,
}: {
  readonly suggestion: Suggestion;
  /** Null while there is only one. */
  readonly computer: string | null;
  /** Under the answer that made it. */
  readonly inChat?: boolean;
}) {
  const m = useMessages();
  const navigation = useNavigation();
  const formatTime = useMessageTimeFormatter();
  const nowMs = useNowMinuteMs();
  const ripple = useResolveClassNames("bg-subtle-strong");
  const { environmentId, card, state } = suggestion;
  const connected = useAtomValue(connectedAtom(environmentId));
  const mayAct = useAtomValue(harnessCommands.actOnCard.permissionAtom(environmentId));
  const openCard = () => navigation.navigate("HarnessCard", { environmentId, cardId: card.id });
  const { running, act, error } = useSuggestion(suggestion, {
    canWrite: connected && mayAct,
    actOnCard: useAtomCommand(harnessCommands.actOnCard, { reportFailure: false }),
    reread: useAtomRefresh(cardsAtom(environmentId)),
    openBrief: openCard,
    now: () => new Date(),
  });
  const { title } = card.proposal;
  const why = useTrouble(card) ?? card.proposal.why;
  const place = [
    state === "aside" && card.asideUntil !== undefined
      ? asideLabel(card.asideUntil, nowMs, formatTime, m)
      : null,
    usePlace(card, computer, inChat),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View className="bg-grouped-card">
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={[title, why, place].join(", ")}
        onPress={openCard}
        android_ripple={{ color: ripple.backgroundColor }}
        unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
        className="gap-0.5 bg-grouped-card px-4 pt-3 pb-3"
      >
        <WholeText
          selectable={false}
          text={title}
          className="text-base font-t3-medium text-foreground"
        />
        <WholeText selectable={false} text={why} className="text-sm text-foreground-secondary" />
        <AppText className="text-xs text-foreground-secondary">{place}</AppText>
      </RowPressable>
      <View className="gap-2 px-4 pb-3">
        <SuggestionAnswers
          suggestion={suggestion}
          running={running}
          act={act}
          onOpenTicket={(code) => navigation.navigate("HarnessTicket", { environmentId, code })}
        />
        {error === null ? null : (
          <AppText
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="text-sm text-danger-foreground"
          >
            {error}
          </AppText>
        )}
      </View>
    </View>
  );
}
