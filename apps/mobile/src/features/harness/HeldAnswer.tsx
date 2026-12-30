import { useAtomValue } from "@effect/atom-react";
import { takenBackWords, type TestCard } from "@t3tools/client-runtime/harness/test-card";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest, HarnessTestQuestion } from "@t3tools/contracts/harnessTests";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { harnessCommands } from "../../state/harness";
import { useAtomCommand } from "../../state/use-atom-command";
import { TestNotice } from "./TestParts";
import { type TakenBack, useHeldAnswer } from "./useHeldAnswer";

/** `useHeldAnswer` for a test of this app. */
export function useHeldTestAnswer(
  environmentId: EnvironmentId,
  { ticket, run }: Pick<HarnessTest, "ticket" | "run">,
  { requestId, held }: Pick<HarnessTestQuestion, "requestId" | "held">,
  /** Its computer is there, and what shows is what it says now. */
  connected: boolean,
) {
  const mayTakeBack = useAtomValue(harnessCommands.takeBackTest.permissionAtom(environmentId));
  return useHeldAnswer(
    { environmentId, ticket, run, requestId, since: held?.since ?? null },
    {
      canSend: connected && mayTakeBack,
      send: useAtomCommand(harnessCommands.takeBackTest, { reportFailure: false }),
    },
  );
}

/** What became of a yes that was taken back. */
export function TakenBackNotice({ taken, error }: TakenBack) {
  const m = useMessages();
  if (error !== null) return <ErrorBanner message={error} />;
  return taken === null ? null : <TestNotice {...takenBackWords(taken.said, m)} tone="plain" />;
}

/** A yes that waits for checks, with the owner's way out of it, or what became of it. */
export function HeldAnswer(props: {
  readonly environmentId: EnvironmentId;
  readonly test: Pick<HarnessTest, "ticket" | "run">;
  readonly question: Pick<HarnessTestQuestion, "requestId" | "held">;
  readonly held: TestCard["held"];
  readonly connected: boolean;
}) {
  const gt = useGT();
  const { held } = props;
  const { busy, error, takeBack, taken } = useHeldTestAnswer(
    props.environmentId,
    props.test,
    props.question,
    props.connected,
  );
  return (
    <>
      {held === null ? null : (
        <View className="flex-row flex-wrap items-center gap-2">
          <View className="min-w-[45%] shrink grow">
            <TestNotice {...held} tone="now" />
          </View>
          <Button
            size="compact"
            label={gt`Don't put it live yet`}
            loading={busy}
            disabled={takeBack === null && !busy}
            onPress={() => takeBack?.()}
          />
        </View>
      )}
      <TakenBackNotice taken={held === null ? taken : null} error={error} />
    </>
  );
}
