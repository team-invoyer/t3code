import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { ticketCodeOf, titleWithoutCode } from "@t3tools/client-runtime/harness/ticket-code";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ownPullRequest } from "@t3tools/contracts/tickets";
import { part, plural, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useQuietThreadShell } from "../../state/entities";
import { computersAtom, harnessCommands } from "../../state/harness";
import { useAtomCommand } from "../../state/use-atom-command";
import { useReturnToThread } from "../threads/thread-inspector-navigation";
import { useMerge } from "./useMerge";
import { useRecordVisit } from "./useRecordVisit";

function mergeOf(shell: EnvironmentThreadShell | null) {
  const code = shell === null ? null : ticketCodeOf(shell);
  const link = shell === null ? undefined : ownPullRequest(shell.pullRequests);
  if (shell === null || code === null || link === undefined) return null;
  return {
    environmentId: shell.environmentId,
    threadId: shell.id,
    code,
    ticketTitle: titleWithoutCode(shell.title, code),
    number: link.number,
    snapshot: link.snapshot,
  };
}

/** The owner's merge of a chat's pull request. The tap approves the commit that shows here. */
export function MergeSheet(
  props: StaticScreenProps<{
    readonly environmentId: string;
    readonly threadId: string;
  }>,
) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, threadId } = props.route.params;
  const shell = useQuietThreadShell({
    environmentId: EnvironmentId.make(environmentId),
    threadId: ThreadId.make(threadId),
  });
  // The chat can get another pull request; the one the owner opened stays while this is open.
  const [shown] = useState(() => mergeOf(shell));
  return shown === null ? (
    <FitSheet
      header={<SheetHeader title={gt`Merge pull request`} onClose={() => navigation.goBack()} />}
    >
      <AppText className="text-base text-foreground-muted">
        {gt`This chat has no pull request to merge.`}
      </AppText>
    </FitSheet>
  ) : (
    <Merge {...shown} />
  );
}

function Merge(props: NonNullable<ReturnType<typeof mergeOf>>) {
  const gt = useGT();
  const navigation = useNavigation();
  const returnToThread = useReturnToThread();
  const recordVisit = useRecordVisit();
  const { environmentId, threadId, code, number, snapshot } = props;
  const computer = useAtomValue(computersAtom).find(
    (entry) => entry.environmentId === environmentId,
  );
  const mayMerge = useAtomValue(harnessCommands.mergePullRequest.permissionAtom(environmentId));
  const connected = computer?.connected === true;
  const { state, merge, readAgain } = useMerge(
    { environmentId, threadId, code, number },
    {
      connected: connected && mayMerge,
      readHead: useAtomCommand(harnessCommands.pullRequestHead, { reportFailure: false }),
      merge: useAtomCommand(harnessCommands.mergePullRequest, { reportFailure: false }),
      recordVisit: () => recordVisit({ environmentId, threadId }),
      onMerged: () => {
        if (navigation.isFocused()) navigation.goBack();
      },
    },
  );
  const facts = [
    {
      label: gt`Latest commit`,
      detail:
        state.kind === "reading"
          ? gt`Reading…`
          : state.kind === "ready" || state.kind === "merging"
            ? state.headSha.slice(0, 8)
            : null,
    },
    {
      label: gt`Changes`,
      detail:
        snapshot?.changedFiles === undefined
          ? null
          : [
              gt`${plural({ count: snapshot.changedFiles }, { one: part`${{ count: snapshot.changedFiles }} file`, other: part`${{ count: snapshot.changedFiles }} files` })}`,
              snapshot.additions === undefined || snapshot.deletions === undefined
                ? null
                : `+${snapshot.additions} −${snapshot.deletions}`,
            ]
              .filter(Boolean)
              .join(", "),
    },
  ].flatMap(({ label, detail }) => (detail === null ? [] : [{ label, detail }]));
  const checks = {
    passing: gt`Checks passing`,
    failing: gt`Checks failing`,
    pending: gt`Checks pending`,
  };
  const openChat = () => returnToThread({ environmentId, threadId });
  const over = state.kind === "merged" || state.kind === "notTold";

  return (
    <FitSheet
      header={
        <SheetHeader
          title={gt`Merge pull request ${{ number }}?`}
          onClose={() => navigation.goBack()}
          // Closed meanwhile, the sheet could not say what became of it.
          dismissDisabled={state.kind === "merging"}
        />
      }
      footer={
        over ? (
          <Button fullWidth tone="primary" label={gt`Open chat`} onPress={openChat} />
        ) : (
          <View className="gap-3">
            <AppText className="px-1 text-sm text-foreground-secondary">
              {gt`Merging also approves it, and may put it live.`}
            </AppText>
            <View className="flex-row gap-3">
              <View className="flex-1">
                <Button
                  fullWidth
                  label={gt`Not yet`}
                  disabled={state.kind === "merging"}
                  onPress={() => navigation.goBack()}
                />
              </View>
              <View className="flex-1">
                <Button
                  fullWidth
                  tone="primary"
                  label={gt({ context: "verb, merge a pull request" })`Merge`}
                  loading={state.kind === "merging"}
                  disabled={merge === null}
                  onPress={() => merge?.()}
                />
              </View>
            </View>
          </View>
        )
      }
    >
      <View className="gap-0.5">
        <AppText className="font-mono text-sm text-primary-text">{code}</AppText>
        <AppText className="text-base font-t3-bold text-foreground">{props.ticketTitle}</AppText>
      </View>
      {over ? null : (
        <Button
          size="compact"
          label={gt`Open chat`}
          disabled={state.kind === "merging"}
          onPress={openChat}
        />
      )}
      {state.kind === "failed" ? (
        // Not in the place of Merge, where a second tap would land on it.
        <View className="gap-3">
          {state.waits ? (
            <AppText className="text-sm text-foreground-secondary">{state.message}</AppText>
          ) : (
            <ErrorBanner message={state.message} />
          )}
          <Button
            size="compact"
            label={gt`Try again`}
            disabled={readAgain === null}
            onPress={() => readAgain?.()}
          />
        </View>
      ) : null}
      {state.kind === "notTold" ? (
        <Notice
          tone="warning"
          title={gt`Pull request ${{ number }} is merged, but its chat does not know`}
          message={gt`Write to the chat, so that it goes on with shipping.`}
        />
      ) : null}
      {connected || computer === undefined || state.kind === "failed" ? null : (
        <Notice tone="warning" message={gt`${{ computer: computer.name }} is not connected.`} />
      )}
      {snapshot === null ? null : (
        <AppText className="text-base text-foreground">
          {gt`${{ branch: snapshot.headBranch }} into ${{ base: snapshot.baseBranch }}`}
        </AppText>
      )}
      {facts.length === 0 && snapshot?.checksState == null ? null : (
        <ListSection separated>
          {facts.map((fact) => (
            <ListRowLayout key={fact.label} {...fact} />
          ))}
          {snapshot?.checksState == null ? null : (
            <ListRowLayout key="checks" label={checks[snapshot.checksState]} />
          )}
        </ListSection>
      )}
    </FitSheet>
  );
}
