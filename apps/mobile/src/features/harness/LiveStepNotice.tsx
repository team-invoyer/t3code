import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { TestCard } from "@t3tools/client-runtime/harness/test-card";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTestRow } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { harnessCommands } from "../../state/harness";
import { cn } from "../../lib/cn";
import { useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { AskChat } from "./NotLiveYet";
import { StoppedCommands } from "./StoppedCommands";
import { TestNotice } from "./TestParts";
import { TONE_TEXT } from "./testTones";
import { useRecordVisit } from "./useRecordVisit";
import { useTakeBack } from "./useTakeBack";
import { useTicketChat } from "./useTicketChat";

/**
 * How the live step on another computer stands, and the owner's way to stop one that still waits.
 * One that stopped at a command shows that command, and can be left as it is or asked about again.
 * It stays drawn without a step: what the server says of it is mostly about one that has gone.
 */
export function LiveStepNotice({
  environmentId,
  test,
  step,
  connected,
  isTitled = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly test: Pick<
    HarnessTestRow,
    "liveStep" | "question" | "record" | "run" | "ticket" | "commandsWait"
  >;
  readonly step: TestCard["liveStep"];
  readonly connected: boolean;
  /** What stands over it says already how the step stands. */
  readonly isTitled?: boolean;
}) {
  const gt = useGT();
  const { commandsWait, liveStep, question, record, run, ticket } = test;
  const mayTakeBack = useAtomValue(harnessCommands.takeBackTest.permissionAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthAccessWriteScope);
  // Answered, the test no longer says which chat asked.
  const chat = useTicketChat(environmentId, ticket);
  const recordVisit = useRecordVisit();
  const { busy, error, press, said } = useTakeBack(
    { environmentId, ticket, run, since: liveStep?.since ?? null },
    {
      canSend: connected && mayTakeBack,
      send: useAtomCommand(harnessCommands.takeBackTest, { reportFailure: false }),
      recordVisit: () => {
        if (chat !== null) recordVisit({ environmentId, threadId: chat });
      },
    },
  );
  // Asked again, or live, there is nothing left of it to say.
  const refusal = question === null && record?.live == null ? error : null;
  // Merged, with commands that wait: the page says so itself.
  const word = question === null && step === null && commandsWait !== true ? said : null;
  if (step === null && refusal === null && word === null) return null;
  const hasStopped = liveStep?.state === "stopped";
  const takeBack = step?.canTakeBack ? (
    <Button
      size="compact"
      label={hasStopped ? gt`Leave it` : gt`Don't put it live yet`}
      loading={busy}
      disabled={press === null && !busy}
      onPress={() => press?.()}
    />
  ) : null;
  return (
    <View className="gap-1.5">
      {step === null ? null : hasStopped && question?.kind === "go-live" ? (
        step.stoppedAt === undefined ? null : (
          <StoppedCommands ran={step.stoppedAt.ran} command={null} />
        )
      ) : hasStopped ? (
        <View className="gap-2.5">
          {isTitled ? null : (
            <View className="gap-0.5">
              <AppText className={cn("text-base font-t3-bold", TONE_TEXT.bad)}>
                {step.title}
              </AppText>
              {step.detail === null ? null : (
                <AppText className="text-sm text-foreground-secondary">{step.detail}</AppText>
              )}
            </View>
          )}
          {step.stoppedAt === undefined ? null : <StoppedCommands {...step.stoppedAt} />}
          <View className="flex-row flex-wrap justify-end gap-2">
            {takeBack}
            {chat === null ? null : <AskChat again chat={scopeThreadRef(environmentId, chat)} />}
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap items-center gap-2">
          <View className="min-w-[45%] shrink grow">
            <TestNotice {...step} />
          </View>
          {takeBack}
        </View>
      )}
      {step?.canTakeBack === true && connected && denied ? (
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
