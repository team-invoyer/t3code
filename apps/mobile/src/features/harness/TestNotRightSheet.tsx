import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { testOfTicket } from "@t3tools/client-runtime/harness/tests";
import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { HARNESS_TEST_ANSWERS } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import { type ReactNode, use } from "react";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { connectedAtom, harnessCommands, testsAtom } from "../../state/harness";
import { NO_QUESTION, testRemarkAtom, writeTestRemark } from "../../state/testRemarks";
import { useAtomCommand } from "../../state/use-atom-command";
import { TakenBackNotice } from "./HeldAnswer";
import { useTellTicketsChat } from "./NotLiveYet";
import { ticketName, useTicketTitle } from "./TicketName";
import { useTakenBack } from "./useHeldAnswer";
import { useRecordVisit } from "./useRecordVisit";
import { useTestAnswer } from "./useTestAnswer";
import { useTicketChat } from "./useTicketChat";

interface About {
  readonly environmentId: EnvironmentId;
  readonly ticket: string;
}

/** What is not right about a test, in the owner's words. The agent fixes it and tests again. */
export function TestNotRightSheet({
  route,
}: StaticScreenProps<{
  readonly environmentId: string;
  readonly ticket: string;
  /** Left out for a test that asks nothing: its chat gets the words. */
  readonly asked?: { readonly run: string; readonly requestId: string };
}>) {
  const { ticket, asked } = route.params;
  const about = { environmentId: EnvironmentId.make(route.params.environmentId), ticket };
  const threadId = useTicketChat(about.environmentId, ticket);
  if (asked !== undefined) {
    return (
      <ToQuestion {...about} run={asked.run} requestId={RuntimeRequestId.make(asked.requestId)} />
    );
  }
  return threadId === null ? (
    <Remark {...about} asked={NO_QUESTION} sending={false} send={null} />
  ) : (
    <ToChat {...about} chat={scopeThreadRef(about.environmentId, threadId)} />
  );
}

function ToQuestion(props: About & { readonly run: string; readonly requestId: RuntimeRequestId }) {
  const { environmentId, ticket, run, requestId } = props;
  const navigation = useNavigation();
  const recordVisit = useRecordVisit();
  const registry = use(RegistryContext);
  const takenBack = useTakenBack(environmentId, requestId);
  const connected = useAtomValue(connectedAtom(environmentId));
  const mayAnswer = useAtomValue(harnessCommands.answerTest.permissionAtom(environmentId));
  const { sending, error, answer } = useTestAnswer(
    { environmentId, ticket, run, requestId, options: [HARNESS_TEST_ANSWERS.notRight] },
    {
      canAnswer: connected && mayAnswer,
      send: useAtomCommand(harnessCommands.answerTest, { reportFailure: false }),
      onAnswered: () => {
        writeTestRemark(environmentId, ticket, { text: "", asked: requestId });
        const question = testOfTicket(registry.get(testsAtom).tests, environmentId, ticket)?.test
          .question;
        if (question?.requestId === requestId)
          recordVisit({ environmentId, threadId: question.threadId });
        if (navigation.isFocused()) navigation.goBack();
      },
      // The page keeps what was written, and shows the answer that counted.
      onAnsweredElsewhere: () => {
        if (navigation.isFocused()) navigation.goBack();
      },
    },
  );
  return (
    <Remark
      {...props}
      asked={requestId}
      sending={sending !== null}
      send={answer === null ? null : (text) => answer(HARNESS_TEST_ANSWERS.notRight, text)}
    >
      {error === null ? <TakenBackNotice {...takenBack} /> : <ErrorBanner message={error} />}
    </Remark>
  );
}

function ToChat(props: About & { readonly chat: ScopedThreadRef }) {
  const { environmentId, ticket, chat } = props;
  const navigation = useNavigation();
  const { busy, error, sayNotRight } = useTellTicketsChat(chat, () => {
    writeTestRemark(environmentId, ticket, { text: "", asked: NO_QUESTION });
    if (navigation.isFocused()) navigation.goBack();
  });
  return (
    <Remark {...props} asked={NO_QUESTION} sending={busy} send={sayNotRight}>
      {error === null ? null : <ErrorBanner message={error} />}
    </Remark>
  );
}

function Remark({
  environmentId,
  ticket,
  asked,
  sending,
  send,
  children,
}: About & {
  readonly asked: string;
  readonly sending: boolean;
  /** Null while nothing can be sent. */
  readonly send: ((text: string) => void) | null;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { text } = useAtomValue(testRemarkAtom(environmentId, ticket));
  const connected = useAtomValue(connectedAtom(environmentId));
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={
        <SheetHeader
          title={gt`What is not right?`}
          subtitle={ticketName(ticket, useTicketTitle(environmentId, ticket))}
          onClose={() => navigation.goBack()}
          // Closed meanwhile, the sheet could not say that it did not arrive.
          dismissDisabled={sending}
        />
      }
      footer={
        <Button
          fullWidth
          tone="primary"
          answers={asked}
          label={gt({ context: "verb, sends what is not right" })`Send`}
          loading={sending}
          disabled={send === null || text.trim() === ""}
          onPress={() => send?.(text)}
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
        editable={!sending}
        value={text}
        onChangeText={(next) => writeTestRemark(environmentId, ticket, { text: next, asked })}
      />
      {children}
      {connected ? null : (
        <AppText className="text-sm text-foreground-muted">
          {gt`Not connected. Your text stays here.`}
        </AppText>
      )}
    </FitSheet>
  );
}
