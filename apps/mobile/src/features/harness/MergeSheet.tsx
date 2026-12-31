import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { ticketCodeOf, titleWithoutCode } from "@t3tools/client-runtime/harness/ticket-code";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ownPullRequest, type TicketPullRequestHead } from "@t3tools/contracts/tickets";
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
import { useLargeText } from "./CardText";
import { useMerge } from "./useMerge";
import { useRecordVisit } from "./useRecordVisit";

const repositoryOf = ({ host, repository }: TicketPullRequestHead) =>
  host === "github.com" ? repository : `${host}/${repository}`;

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

/** The owner's merge of a chat's pull request. The tap approves the merge that shows here. */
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
  const head = state.kind === "ready" || state.kind === "merging" ? state.head : null;
  // The chat's own picture of it is older: it can be about another branch.
  const counted = head !== null && snapshot?.baseBranch === head.baseBranch ? snapshot : null;
  const facts = [
    {
      label: gt`Latest commit`,
      detail: head?.headSha.slice(0, 8) ?? (state.kind === "reading" ? gt`Reading…` : null),
    },
    {
      label: gt`Changes`,
      detail:
        counted?.changedFiles === undefined
          ? null
          : [
              gt`${plural({ count: counted.changedFiles }, { one: part`${{ count: counted.changedFiles }} file`, other: part`${{ count: counted.changedFiles }} files` })}`,
              counted.additions === undefined || counted.deletions === undefined
                ? null
                : `+${counted.additions} −${counted.deletions}`,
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
  // Above the buttons it would take the room of the branch it goes into.
  const large = useLargeText();
  const alsoApproves = (
    <AppText className="text-sm text-foreground-secondary">
      {gt`Merging also approves it, and may put it live.`}
    </AppText>
  );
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
            {large ? null : <View className="px-1">{alsoApproves}</View>}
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
                  answers={`${number} ${head?.baseBranch} ${head?.headSha}`}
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
      {head === null ? null : (
        // A row would cut a long name.
        <AppText className="text-base text-foreground">
          {gt`Into ${{ base: head.baseBranch }} of ${{ repository: repositoryOf(head) }}`}
        </AppText>
      )}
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
      {facts.length === 0 ? null : (
        <ListSection separated>
          {facts.map((fact) => (
            <ListRowLayout key={fact.label} {...fact} />
          ))}
          {counted?.checksState == null ? null : (
            <ListRowLayout key="checks" label={checks[counted.checksState]} />
          )}
        </ListSection>
      )}
      {large && !over ? alsoApproves : null}
    </FitSheet>
  );
}
