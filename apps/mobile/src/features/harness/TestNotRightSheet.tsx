import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { testOfTicket } from "@t3tools/client-runtime/harness/tests";
import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_TEST_ANSWERS } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import { use } from "react";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { connectedAtom, harnessCommands, testsAtom } from "../../state/harness";
import { testRemarkAtom, writeTestRemark } from "../../state/testRemarks";
import { useAtomCommand } from "../../state/use-atom-command";
import { TakenBackNotice } from "./HeldAnswer";
import { useTakenBack } from "./useHeldAnswer";
import { useRecordVisit } from "./useRecordVisit";
import { useTestAnswer } from "./useTestAnswer";

/** What is not right about a test, in the owner's words. The agent fixes it and tests again. */
export function TestNotRightSheet({
  route,
}: StaticScreenProps<{
  readonly environmentId: string;
  readonly ticket: string;
  readonly run: string;
  readonly requestId: string;
}>) {
  const gt = useGT();
  const navigation = useNavigation();
  const recordVisit = useRecordVisit();
  const registry = use(RegistryContext);
  const { ticket, run } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const requestId = RuntimeRequestId.make(route.params.requestId);
  const { text } = useAtomValue(testRemarkAtom(environmentId, ticket));
  const write = (next: string) =>
    writeTestRemark(environmentId, ticket, { text: next, asked: requestId });
  const takenBack = useTakenBack(requestId);
  const connected = useAtomValue(connectedAtom(environmentId));
  const mayAnswer = useAtomValue(harnessCommands.answerTest.permissionAtom(environmentId));
  const { sending, error, answer } = useTestAnswer(
    { environmentId, ticket, run, requestId, options: [HARNESS_TEST_ANSWERS.notRight] },
    {
      canAnswer: connected && mayAnswer,
      send: useAtomCommand(harnessCommands.answerTest, { reportFailure: false }),
      onAnswered: () => {
        write("");
        const question = testOfTicket(registry.get(testsAtom).tests, environmentId, ticket)?.test
          .question;
        if (question?.requestId === requestId)
          recordVisit({ environmentId, threadId: question.threadId });
        if (navigation.isFocused()) navigation.goBack();
      },
    },
  );
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={
        <SheetHeader
          title={gt`What is not right?`}
          subtitle={ticket}
          onClose={() => navigation.goBack()}
          // Closed meanwhile, the sheet could not say that it did not arrive.
          dismissDisabled={sending !== null}
        />
      }
      footer={
        <Button
          fullWidth
          tone="primary"
          label={gt({ context: "verb, sends what is not right" })`Send`}
          loading={sending !== null}
          disabled={answer === null || text.trim() === ""}
          onPress={() => answer?.(HARNESS_TEST_ANSWERS.notRight, text)}
        />
      }
    >
      <AppTextInput
        multiline
        autoFocus
        className="min-h-32"
        style={{ textAlignVertical: "top" }}
        accessibilityLabel={gt`What is not right`}
        placeholder={gt`What did you see, and what did you expect?`}
        editable={sending === null}
        value={text}
        onChangeText={write}
      />
      {error === null ? <TakenBackNotice {...takenBack} /> : <ErrorBanner message={error} />}
      {connected ? null : (
        <AppText className="text-sm text-foreground-muted">
          {gt`Not connected. Your text stays here.`}
        </AppText>
      )}
    </FitSheet>
  );
}
