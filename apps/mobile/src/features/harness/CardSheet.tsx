import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  draftLabel,
  type SessionCard,
  suggestions,
} from "@t3tools/client-runtime/harness/waiting-items";
import type { HarnessOwnerCard } from "@t3tools/contracts/harnessWaiting";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Notice } from "../../components/ui/Notice";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useNowMinuteMs } from "../../lib/clock";
import { cardsAtom, computersAtom, harnessCommands } from "../../state/harness";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SuggestionAnswers, usePlace, useTrouble } from "./SuggestionCard";
import { ticketName, useTicketTitle } from "./TicketName";
import { useCard } from "./useCard";
import { WholeText } from "./WholeText";

/** What goes out to Invoyer as it is written here. */
type Write = Exclude<HarnessOwnerCard["proposal"], { readonly kind: "session" }>;

/** What an agent wants to book, post, create or start, as it will go out, for the owner's answer. */
export function CardSheet(
  props: StaticScreenProps<{
    readonly environmentId: string;
    readonly cardId: string;
  }>,
) {
  const gt = useGT();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const computers = useAtomValue(computersAtom);
  const computer = computers.find((entry) => entry.environmentId === environmentId);
  const connected = computer?.connected === true;
  const mayAct = useAtomValue(harnessCommands.actOnCard.permissionAtom(environmentId));
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const now = useNowMinuteMs();
  const { card, message, running, act } = useCard(
    { environmentId, cardId: props.route.params.cardId },
    {
      cardsAtom,
      canWrite: connected && mayAct,
      actOnCard: useAtomCommand(harnessCommands.actOnCard, { reportFailure: false }),
      onDone: () => {
        if (navigation.isFocused()) navigation.goBack();
      },
      now: () => new Date(),
    },
  );
  const busy = running !== null;
  const [suggestion] =
    card.kind === "shown"
      ? suggestions([{ environmentId, computer: "", cards: [card.card] }], shells, now)
      : [];
  // Started elsewhere meanwhile: only its chat is left of it.
  const decided = card.kind === "gone" || suggestion?.state === "started";
  const shown = card.kind === "shown" && !decided ? card.card : null;
  const write = shown === null || shown.proposal.kind === "session" ? null : shown.proposal;
  const ticketTitle = useTicketTitle(environmentId, shown?.ticketCode ?? null);

  const title = () => {
    if (shown === null) return gt`Confirm`;
    switch (shown.proposal.kind) {
      case "clientDraft":
        return gt`Reply to the client`;
      case "task":
        return gt`New task from ${{ code: shown.ticketCode }}`;
      case "timeEntry":
        return gt`Time entry`;
      case "session":
        return gt`Suggested`;
    }
  };
  const accept = (proposal: Write) => {
    switch (proposal.kind) {
      case "clientDraft":
        return gt({ context: "verb, send a reply to a client" })`Post`;
      case "task":
        return gt({ context: "verb, create a task" })`Create`;
      case "timeEntry":
        return gt`Book ${{ hours: proposal.hours }}h`;
    }
  };

  return (
    <FitSheet
      header={
        <SheetHeader
          title={title()}
          subtitle={
            shown === null || write === null || write.kind === "task"
              ? undefined
              : ticketName(shown.ticketCode, ticketTitle)
          }
          onClose={() => navigation.goBack()}
          // Closed meanwhile, the sheet could not say that nothing was written.
          dismissDisabled={busy}
        />
      }
      footer={
        shown === null ? undefined : write === null ? (
          suggestion === undefined ? undefined : (
            <SuggestionAnswers
              suggestion={suggestion}
              running={running}
              act={busy ? null : act}
              onOpenTicket={(code) =>
                // A page opened from a sheet would lie in it.
                navigation.dispatch(StackActions.replace("HarnessTicket", { environmentId, code }))
              }
            />
          )
        ) : (
          <View className="flex-row gap-3">
            <View className="flex-1">
              <Button
                fullWidth
                label={gt`Dismiss`}
                disabled={busy || act === null}
                onPress={() => act?.("dismiss")}
              />
            </View>
            <View className="flex-1">
              <Button
                fullWidth
                tone="primary"
                answers={shown?.seen}
                label={accept(write)}
                loading={busy}
                disabled={act === null}
                onPress={() => act?.("accept")}
              />
            </View>
          </View>
        )
      }
    >
      {message === null ? null : <Notice tone={message.tone} message={message.text} />}
      {connected || computer === undefined ? null : (
        <Notice tone="warning" message={gt`${{ computer: computer.name }} is not connected.`} />
      )}
      {shown !== null && write !== null ? (
        <CardText proposal={write} unconfirmed={shown.unconfirmedAt !== null && message === null} />
      ) : suggestion !== undefined && !decided ? (
        <SuggestionText
          card={suggestion.card}
          computer={computers.length > 1 ? (computer?.name ?? null) : null}
          warn={message === null}
        />
      ) : card.kind === "unread" ? (
        <Notice tone="danger" message={card.message} />
      ) : (
        <AppText className="text-base text-foreground-muted">
          {decided ? gt`Decided already, or replaced by a newer one.` : gt`Reading…`}
        </AppText>
      )}
    </FitSheet>
  );
}

/** Written by an agent, so all of it is plain text. */
function CardText({
  proposal,
  unconfirmed,
}: {
  readonly proposal: Write;
  readonly unconfirmed: boolean;
}) {
  const gt = useGT();
  const heading = () => {
    switch (proposal.kind) {
      case "clientDraft":
        return draftLabel(proposal.label) ?? "";
      case "task":
        return [proposal.project.name, proposal.parentCode].filter(Boolean).join(" · ");
      case "timeEntry":
        return [proposal.chain, proposal.runningTotal].filter(Boolean).join(" · ");
    }
  };
  const about = heading();
  return (
    <>
      {unconfirmed ? (
        <Notice
          tone="warning"
          message={gt`Invoyer did not confirm the last write. Check Invoyer first.`}
        />
      ) : null}
      {about === "" ? null : (
        <AppText selectable className="text-sm text-foreground-secondary">
          {about}
        </AppText>
      )}
      {proposal.kind === "task" ? (
        <AppText selectable className="text-base font-t3-bold text-foreground">
          {proposal.title}
        </AppText>
      ) : null}
      <AppText selectable className="text-base text-foreground">
        {proposal.kind === "clientDraft" ? proposal.text : proposal.description}
      </AppText>
    </>
  );
}

/** The whole brief: exactly what Start hands over. Plain text too. */
function SuggestionText(props: {
  readonly card: SessionCard;
  readonly computer: string | null;
  readonly warn: boolean;
}) {
  const gt = useGT();
  const { startsAt, worksOn } = props.card;
  const { title, why, prompt, repository } = props.card.proposal;
  const trouble = useTrouble(props.card);
  const works = worksOn ?? repository;
  return (
    <>
      {trouble === null || !props.warn ? null : <Notice tone="warning" message={trouble} />}
      <AppText selectable className="text-sm text-foreground-secondary">
        {usePlace(props.card, props.computer)}
      </AppText>
      {works === null && startsAt === undefined ? null : (
        <AppText selectable className="text-sm text-foreground-secondary">
          {works === null
            ? gt`No repository on this computer`
            : gt`Works in ${{ repository: works }}`}
        </AppText>
      )}
      <WholeText text={title} className="text-base font-t3-bold text-foreground" />
      <WholeText text={why} className="text-base text-foreground" />
      <WholeText text={prompt} className="text-base text-foreground" />
    </>
  );
}
