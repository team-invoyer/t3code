import { ownerText } from "@t3tools/shared/ownerText";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { parkedQueue } from "@t3tools/client-runtime/harness/ticket-detail";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { connectedAtom, harnessCommands, harnessQueries } from "../../state/harness";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { PARKED_ANSWER_MAX, useParkedAnswers } from "./useParkedAnswers";
import { useRecordVisit } from "./useRecordVisit";

/** A ticket's parked questions, one at a time. */
export function ParkedSheet({
  route,
}: StaticScreenProps<{
  readonly environmentId: string;
  readonly code: string;
}>) {
  const gt = useGT();
  const navigation = useNavigation();
  const recordVisit = useRecordVisit();
  const { code } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const unitsAtom = harnessQueries.units({ environmentId, input: { ticket: code } });
  const units = useEnvironmentQuery(unitsAtom);
  const ticket = useEnvironmentQuery(harnessQueries.ticket({ environmentId, input: { code } }));
  const reread = useAtomRefresh(unitsAtom);
  const connected = useAtomValue(connectedAtom(environmentId));
  const mayOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const noCoordinator = units.data !== null && units.data.coordinatorThreadId === null;
  const parked = useParkedAnswers(
    {
      environmentId,
      code,
      questions:
        units.data === null || ticket.data === null
          ? []
          : parkedQueue(units.data, ticket.data.handoff),
    },
    {
      canSend: connected && mayOperate && units.data !== null && !noCoordinator,
      answerParked: useAtomCommand(harnessCommands.answerParked, { reportFailure: false }),
      onSent: (threadId) => {
        recordVisit({ environmentId, threadId: threadId as ThreadId });
        reread();
        if (navigation.isFocused()) navigation.goBack();
      },
      reread,
    },
  );
  const { current } = parked;
  // On the last question both buttons send all answers.
  const asked = JSON.stringify([code, current?.unit, current?.question]);
  const failure = units.error ?? ticket.error;
  const reading = units.data === null || ticket.data === null;

  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={
        <SheetHeader
          title={gt`Parked questions`}
          subtitle={
            current === null
              ? code
              : gt`${{ code }} · ${{ position: parked.position }} of ${{ total: parked.total }}`
          }
          onClose={() => navigation.goBack()}
          // Closed meanwhile, the sheet could not say that they did not arrive.
          dismissDisabled={parked.sending}
        />
      }
      footer={
        current === null ? undefined : (
          <View className="flex-row gap-3">
            <Button
              answers={asked}
              label={gt({ context: "skip a parked question" })`Skip`}
              disabled={parked.skip === null}
              onPress={() => parked.skip?.()}
            />
            <View className="flex-1">
              <Button
                fullWidth
                tone="primary"
                answers={asked}
                label={
                  parked.last
                    ? gt({ context: "verb, sends all answers" })`Send answers`
                    : gt({ context: "verb, goes to the next question" })`Next`
                }
                loading={parked.sending}
                disabled={parked.answer === null}
                onPress={() => parked.answer?.()}
              />
            </View>
          </View>
        )
      }
    >
      {current === null ? (
        failure !== null && reading ? (
          <ErrorBanner message={failure} />
        ) : (
          <AppText className="text-base text-foreground-muted">
            {reading ? gt`Reading the questions…` : gt`No question is open any more.`}
          </AppText>
        )
      ) : (
        <>
          {current.unitTitle === null ? null : (
            <AppText className="text-xs text-foreground-muted">{current.unitTitle}</AppText>
          )}
          <AppText selectable className="text-base font-t3-medium text-foreground">
            {ownerText(current.question)}
          </AppText>
          <AppTextInput
            // A new question starts with an empty box and its own focus.
            key={parked.position}
            multiline
            className="min-h-24"
            style={{ textAlignVertical: "top" }}
            accessibilityLabel={gt`Your answer`}
            placeholder={gt`Your answer`}
            maxLength={PARKED_ANSWER_MAX}
            editable={!parked.sending}
            value={parked.text}
            onChangeText={parked.setText}
          />
          {parked.problem === null ? null : <ErrorBanner message={parked.problem} />}
          {connected && !noCoordinator ? null : (
            <AppText className="text-sm text-foreground-muted">
              {connected
                ? gt`This ticket has no chat that takes answers yet.`
                : gt`Not connected. Your answers stay here.`}
            </AppText>
          )}
        </>
      )}
    </FitSheet>
  );
}
