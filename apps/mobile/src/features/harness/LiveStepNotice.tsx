import { useAtomValue } from "@effect/atom-react";
import type { TestCard } from "@t3tools/client-runtime/harness/test-card";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTestRow } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { harnessCommands } from "../../state/harness";
import { useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { TestNotice } from "./TestParts";
import { useRecordVisit } from "./useRecordVisit";
import { useTakeBack } from "./useTakeBack";
import { useTicketChat } from "./useTicketChat";

/**
 * How the live step on another computer stands, and the owner's way to stop one that still waits.
 * It stays drawn without a step: what the server says of it is mostly about one that has gone.
 */
export function LiveStepNotice({
  environmentId,
  test,
  step,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: Pick<HarnessTestRow, "liveStep" | "question" | "record" | "run" | "ticket">;
  readonly step: TestCard["liveStep"];
  readonly connected: boolean;
}) {
  const gt = useGT();
  const { liveStep, question, record, run, ticket } = test;
  const mayTakeBack = useAtomValue(harnessCommands.takeBackTest.permissionAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthAccessWriteScope);
  // Answered, the test no longer says which chat asked.
  const chat = useTicketChat(environmentId, ticket);
  const recordVisit = useRecordVisit();
  const { busy, error, press, said } = useTakeBack(
    { environmentId, ticket, run, since: liveStep?.since ?? null },
    {
      canSend: connected && mayTakeBack,
      ask: (answer) =>
        void Dialog.confirm({
          title: gt`Don't put it live yet?`,
          message: step?.takeBack ?? "",
          confirmText: gt`Don't put it live`,
          // "Cancel" could be read as cancelling the live step.
          cancelText: gt`Let it go live`,
          ...answer,
        }),
      send: useAtomCommand(harnessCommands.takeBackTest, { reportFailure: false }),
      recordVisit: () => {
        if (chat !== null) recordVisit({ environmentId, threadId: chat });
      },
    },
  );
  // Asked again, or live, there is nothing left of it to say.
  const refusal = question === null && record?.live == null ? error : null;
  const word = question === null && step === null ? said : null;
  if (step === null && refusal === null && word === null) return null;
  return (
    <View className="gap-1.5">
      {step === null ? null : (
        <View className="flex-row flex-wrap items-center gap-2">
          <View className="min-w-[45%] shrink grow">
            <TestNotice {...step} />
          </View>
          {step.takeBack !== undefined ? (
            <Button
              size="compact"
              label={gt`Don't put it live yet`}
              loading={busy}
              disabled={press === null && !busy}
              onPress={() => press?.()}
            />
          ) : null}
        </View>
      )}
      {step?.takeBack !== undefined && connected && denied ? (
        <AppText className="px-1 text-xs text-foreground-secondary">
          {gt`This phone may only read. Pair it again with full access.`}
        </AppText>
      ) : null}
      {word === null ? null : (
        <AppText
          accessibilityLiveRegion="polite"
          className="px-1 text-sm text-foreground-secondary"
        >
          {word}
        </AppText>
      )}
      {refusal === null ? null : (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-sm text-danger-foreground"
        >
          {refusal}
        </AppText>
      )}
    </View>
  );
}
