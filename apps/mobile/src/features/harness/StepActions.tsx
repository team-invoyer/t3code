import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import { ownPullRequest } from "@t3tools/contracts/tickets";
import { looksRight } from "@t3tools/client-runtime/harness/ticket-detail";
import { ticketCodeOf } from "@t3tools/client-runtime/harness/ticket-code";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { uuidv4 } from "../../lib/uuid";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { useQuietThreadShell } from "../../state/entities";
import { connectedAtom, harnessCommands } from "../../state/harness";
import { appAtomRegistry } from "../../state/atom-registry";
import { NO_QUESTION, testRemarkAtom, writeTestRemark } from "../../state/testRemarks";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useRecordVisit } from "./useRecordVisit";
import { AskChat } from "./NotLiveYet";
import { useStepActions, type StepButton } from "./useStepActions";

/** `useStepActions` for a chat of this app, and the sheet that merges its pull request. */
export function useChatStepActions(props: {
  readonly threadRef: ScopedThreadRef;
  readonly chat: HarnessChatStep;
  readonly place: "chat" | "row";
}) {
  const { threadRef, chat } = props;
  const { environmentId, threadId } = threadRef;
  const navigation = useNavigation();
  const shell = useQuietThreadShell(threadRef);
  const connected = useAtomValue(connectedAtom(environmentId));
  const mayOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const mayMerge = useAtomValue(harnessCommands.mergePullRequest.permissionAtom(environmentId));
  const navigateToPullRequest = useNavigateToPullRequest();
  const recordVisit = useRecordVisit();
  const openThread = useOpenThread();
  const pullRequest = shell === null ? undefined : ownPullRequest(shell.pullRequests);
  const openMerge =
    pullRequest === undefined || !mayMerge
      ? null
      : () => navigation.navigate("HarnessMerge", { environmentId, threadId });
  const ticket = shell === null ? null : ticketCodeOf(shell);
  const mayVerify = useAtomValue(harnessCommands.looksRight.permissionAtom(environmentId));
  const setStage = useAtomCommand(harnessCommands.looksRight, { reportFailure: false });
  const actions = useStepActions(
    { threadRef, step: chat, place: props.place },
    {
      canWrite: connected && mayOperate,
      runtimeMode: shell?.runtimeMode ?? null,
      startTurn: useAtomCommand(threadEnvironment.startTurn, { reportFailure: false }),
      snooze: useAtomCommand(threadEnvironment.snooze, { reportFailure: false }),
      unsnooze: useAtomCommand(threadEnvironment.unsnooze, { reportFailure: false }),
      seeChanges:
        shell === null || pullRequest === undefined
          ? null
          : () =>
              void navigateToPullRequest(pullRequest.url, {
                environmentId: String(environmentId),
                projectId: String(shell.projectId),
              }),
      openMerge,
      looksRight:
        ticket === null || !mayVerify
          ? null
          : () => setStage({ environmentId, input: looksRight(ticket) }),
      sayWrong:
        ticket === null
          ? null
          : () => {
              // Written to a question that is gone, it goes on in the field that opens.
              const { text } = appAtomRegistry.get(testRemarkAtom(environmentId, ticket));
              writeTestRemark(environmentId, ticket, { text, asked: NO_QUESTION });
              navigation.navigate("HarnessTestNotRight", {
                environmentId: String(environmentId),
                ticket,
              });
            },
      recordVisit: () => recordVisit(threadRef),
      openSubSession: (asker) =>
        openThread({ environmentId: String(environmentId), threadId: asker }),
      newId: uuidv4,
      now: () => new Date(),
    },
  );
  return { ...actions, openMerge };
}

export function StepButtons(props: {
  readonly buttons: ReadonlyArray<StepButton>;
  readonly error: string | null;
}) {
  if (props.buttons.length === 0 && props.error === null) return null;
  return (
    <View className="gap-2">
      {props.buttons.length === 0 ? null : (
        <View className="flex-row flex-wrap justify-end gap-2">
          {props.buttons.map(({ label, main, disabled, answers, onPress }) => (
            <Button
              key={label}
              label={label}
              size="compact"
              tone={main ? "primary" : "secondary"}
              disabled={disabled}
              answers={answers}
              onPress={onPress}
            />
          ))}
        </View>
      )}
      {props.error === null ? null : (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-sm text-danger-foreground"
        >
          {props.error}
        </AppText>
      )}
    </View>
  );
}

/** The buttons of the open chat's step. Give it a key that changes with the step. */
export function StepActions(props: {
  readonly threadRef: ScopedThreadRef;
  readonly chat: HarnessChatStep;
}) {
  const { asideUntil, step } = props.chat;
  const { buttons, error } = useChatStepActions({ ...props, place: "chat" });
  const again = step.liveStopped !== undefined;
  const waits = asideUntil === null && step.kind === "none" && (step.parked || step.commandsWait);
  if (again || waits) {
    return (
      <View className="shrink flex-row flex-wrap justify-end gap-2">
        <AskChat again={again} chat={props.threadRef} />
      </View>
    );
  }
  return <StepButtons buttons={buttons} error={error} />;
}
