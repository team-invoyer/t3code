import type { TestCard } from "@t3tools/client-runtime/harness/test-card";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTest } from "@t3tools/contracts/harnessTests";
import { splitLiveCommands } from "@t3tools/shared/ownerText";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useRef, useState } from "react";

import { AllowLiveWork, useNotAllowed } from "../live/AllowLiveWork";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { StoppedCommands } from "./LiveCommands";
import { TestNotice } from "./TestNotice";

export type TakeBack = () => Promise<
  AtomCommandResult<{ readonly said?: string | undefined }, unknown>
>;

/** "Don't put it live yet": the first press does it. Asked once more, it could go live meanwhile. */
export function TakeBackButton({
  since,
  hasStopped = false,
  takeBack,
  onResult,
}: {
  /** Since when the step waits: another one can be taken back again. */
  readonly since: string;
  /** It stopped among its commands: what is left does not run then. */
  readonly hasStopped?: boolean;
  /** Null while it can't be done. */
  readonly takeBack: TakeBack | null;
  readonly onResult: (result: Awaited<ReturnType<TakeBack>>) => void;
}) {
  const gt = useGT();
  /** Since when the step waited that was taken back. */
  const [taken, setTaken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Two clicks can arrive before the button is drawn disabled.
  const inFlight = useRef(false);
  const press = () => {
    if (takeBack === null || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void takeBack().then((result) => {
      inFlight.current = false;
      setBusy(false);
      if (result._tag === "Success") setTaken(since);
      onResult(result);
    });
  };
  return (
    <HarnessPillButton
      className="h-6.5 px-3"
      disabled={busy || takeBack === null || taken === since}
      aria-busy={busy}
      onClick={press}
    >
      {hasStopped ? gt`Leave it` : gt`Don't put it live yet`}
    </HarnessPillButton>
  );
}

/**
 * How the live step on another computer stands, and the owner's way to stop one that still waits.
 * It stays mounted without a step: what the server says of it is mostly about one that has gone.
 */
export function LiveStepNotice({
  environmentId,
  test: { commandsWait, liveStep, question, record },
  step,
  isInHeading,
  askAgain,
  takeBack,
  off,
}: {
  /** The ticket's computer. */
  readonly environmentId: EnvironmentId;
  readonly test: Pick<HarnessTest, "commandsWait" | "liveStep" | "question" | "record">;
  readonly step: TestCard["liveStep"];
  /** The heading over it says how it stands; what is left is what comes next. */
  readonly isInHeading: boolean;
  /** Has the chat ask about the command it stopped at; null without a chat. */
  readonly askAgain: ReactNode;
  /** Null while it can't be done; `off` then says why. */
  readonly takeBack: TakeBack | null;
  readonly off: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const notAllowed = useNotAllowed(liveStep?.state === "waiting" ? environmentId : null);
  const [error, setError] = useState<string | null>(null);
  /** What the server said when it was taken back, until another step waits. */
  const [said, setSaid] = useState<{ readonly text: string; readonly of: string } | null>(null);
  const hasStopped = liveStep?.state === "stopped";
  const since = liveStep?.since ?? null;
  const stoppedAt = step?.stoppedAt;
  /** The open question asks about that very command, and shows it with its answers. */
  const isAsked =
    stoppedAt !== undefined &&
    question !== null &&
    splitLiveCommands(question.text).commands.includes(stoppedAt.command.trim());
  if (said !== null && since !== null && since !== said.of) setSaid(null);
  // Asked again, or live, there is nothing left of it to say.
  const refusal = question === null && record?.live == null ? error : null;
  // "Merged, the commands wait" is the heading then.
  const isSaid = question !== null || step !== null || commandsWait === true;
  const word = isSaid ? null : (said?.text ?? null);
  if (step === null && refusal === null && word === null) return null;
  return (
    <div className="flex flex-col items-start gap-2.5">
      {step !== null && hasStopped && step.detail !== null && !isAsked ? (
        <p className="text-xs text-label-secondary">{step.detail}</p>
      ) : null}
      {stoppedAt === undefined || (isAsked && stoppedAt.ran.length === 0) ? null : (
        <StoppedCommands ran={stoppedAt.ran} command={isAsked ? null : stoppedAt.command} />
      )}
      {step === null || hasStopped ? null : notAllowed === null ? (
        isInHeading ? (
          step.detail === null ? null : (
            <p className="text-xs text-label-secondary">{step.detail}</p>
          )
        ) : (
          <TestNotice title={step.title} detail={step.detail} tone={step.tone} />
        )
      ) : (
        <>
          <TestNotice
            title={gt`${{ computer: notAllowed.name }} may not put work live yet`}
            detail={null}
            tone="warning"
          />
          <AllowLiveWork computer={notAllowed} className="min-h-6.5 px-3" />
        </>
      )}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {step?.canTakeBack !== true || since === null ? null : (
          <TakeBackButton
            since={since}
            hasStopped={hasStopped}
            takeBack={takeBack}
            onResult={(result) => {
              setError(result._tag === "Success" ? null : atomCommandFailureMessage(result, m));
              const text = result._tag === "Success" ? result.value.said : undefined;
              setSaid(text === undefined ? null : { text, of: since });
            }}
          />
        )}
        {hasStopped && question === null ? askAgain : null}
      </div>
      {step?.canTakeBack === true && takeBack === null && off !== null ? (
        <p className="text-xs text-warning">{off}</p>
      ) : null}
      {word === null ? null : (
        <p className="text-xs text-label-secondary" role="status">
          {word}
        </p>
      )}
      {refusal === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {refusal}
        </p>
      )}
    </div>
  );
}
