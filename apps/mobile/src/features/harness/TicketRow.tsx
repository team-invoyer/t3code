import { useAtomValue } from "@effect/atom-react";
import {
  isLiveBroken,
  rowStep,
  stepCopy,
  waitsForOwner,
} from "@t3tools/client-runtime/harness/step-copy";
import { ticketDayState } from "@t3tools/client-runtime/harness/ticket-groups";
import { goesOnAlone, type HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { computersAtom, lastTicketHomeAtom } from "../../state/harness";
import { NO_HOME } from "./useTicketPlace";

/** Invoyer's stage number and label. */
export const stageText = ({
  stage,
  stageLabel,
}: Pick<TicketSummary, "stage" | "stageLabel">): string =>
  stageLabel === null ? `${stage}` : `${stage} ${stageLabel}`;

/** One ticket of the day; faded once it is done. */
export function TicketRow(props: {
  readonly ticket: TicketSummary;
  /** What comes next in its chat; null without one. */
  readonly chat: HarnessChatStep | null;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { ticket, chat } = props;
  const several = useAtomValue(computersAtom).length > 1;
  const home = useAtomValue(several ? lastTicketHomeAtom(ticket.code) : NO_HOME);
  const state = ticketDayState(ticket);
  // What is done says so with its stage.
  const next =
    chat === null || chat.step.kind === "done"
      ? null
      : goesOnAlone(chat.step)
        ? rowStep(chat.step, m)
        : stepCopy(chat.step, m).short;
  const about = [
    ticket.project?.name,
    several && home?.kind === "on" ? home.computer.name : null,
    state === "done"
      ? gt({ context: "state of a finished ticket" })`Done`
      : state === "failed"
        ? gt({ context: "state of a ticket" })`Failed`
        : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[ticket.code, ticket.title, stageText(ticket), about, next]
        .filter(Boolean)
        .join(", ")}
      onPress={props.onPress}
      className={cn("gap-1 bg-grouped-card px-4 py-3", state !== "open" && "opacity-50")}
    >
      <View className="flex-row items-center gap-2">
        <AppText className="font-mono text-xs text-primary-text">{ticket.code}</AppText>
        <AppText
          numberOfLines={1}
          className={cn(
            "min-w-0 flex-1 text-right text-xs",
            ticket.stage === 13 ? "text-danger-foreground" : "text-foreground-muted",
          )}
        >
          {stageText(ticket)}
        </AppText>
      </View>
      <AppText numberOfLines={2} className="text-base text-foreground">
        {ticket.title}
      </AppText>
      {about === "" && next === null ? null : (
        <View className="flex-row items-center gap-2">
          <AppText numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {about}
          </AppText>
          {next === null ? null : (
            <AppText
              numberOfLines={1}
              className={cn(
                "max-w-[60%] shrink text-xs font-t3-medium",
                chat !== null && isLiveBroken(chat.step)
                  ? "text-danger-foreground"
                  : chat !== null && waitsForOwner(chat)
                    ? "text-warning-foreground"
                    : "text-foreground-secondary",
              )}
            >
              {next}
            </AppText>
          )}
        </View>
      )}
    </RowPressable>
  );
}
