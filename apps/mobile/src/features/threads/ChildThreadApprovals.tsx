import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { ownerText } from "@t3tools/shared/ownerText";
import { T, useGT, Var } from "gt-react-native";
import { useEnvironmentScope } from "../../state/session";
import { ScrollView, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { childThreadApprovalsAtom } from "../../state/harness";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSingleTap } from "../harness/useSingleTap";
import { passOverRequest } from "./overRequest";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { useOpenThread } from "./thread-inspector-navigation";

function ChildApproval({ entry }: { entry: ChildThreadApproval }) {
  const gt = useGT();
  const openThread = useOpenThread();
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  // The card stays until the thread says that it is answered.
  const { busy, run, error } = useSingleTap({ once: true });
  return (
    <View className="mx-3.5 my-2 gap-2">
      <AppText className="font-t3-bold text-sm text-foreground">
        <T>
          Approval from <Var>{ownerText(entry.title)}</Var>
        </T>
      </AppText>
      <PendingApprovalCard
        environmentId={entry.thread.environmentId}
        canOperateThread={canRespond}
        approval={entry.approval}
        respondingApprovalId={busy ? entry.approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (!canRespond) return;
          run(async () =>
            passOverRequest(
              await respond({
                environmentId: entry.thread.environmentId,
                input: { threadId: entry.thread.threadId, requestId, decision },
              }),
            ),
          );
        }}
      />
      {entry.approval.responseCapability === "live" ? null : (
        // Its run can only be stopped or started again there.
        <Button
          fullWidth
          label={gt`Open the sub-session`}
          onPress={() =>
            openThread({
              environmentId: String(entry.thread.environmentId),
              threadId: String(entry.thread.threadId),
            })
          }
        />
      )}
      {error !== null ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

export function ChildThreadApprovals({
  threadRef,
  maxHeight,
}: {
  threadRef: ScopedThreadRef | null;
  maxHeight: DerivedValue<number>;
}) {
  const gt = useGT();
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: (maxHeight.value * 2) / 3 }));
  if (approvals.length === 0) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      {approvals.length === 1 ? null : (
        <AppText className="mx-3.5 mt-2 text-sm text-foreground-secondary">
          {gt`${{ count: approvals.length }} approvals`}
        </AppText>
      )}
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        {approvals.map((entry) => (
          <ChildApproval
            key={JSON.stringify([
              entry.thread.environmentId,
              entry.thread.threadId,
              entry.approval.requestId,
            ])}
            entry={entry}
          />
        ))}
      </ScrollView>
    </Animated.View>
  );
}
