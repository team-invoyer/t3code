import type { TestCard } from "@t3tools/client-runtime/harness/test-card";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
} from "@t3tools/client-runtime/state/runtime";
import type { HarnessTest } from "@t3tools/contracts/harnessTests";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { TestNotice } from "./TestNotice";

export type TakeBack = () => Promise<
  AtomCommandResult<{ readonly said?: string | undefined }, unknown>
>;

/** "Don't put it live yet", which asks once more. */
export function TakeBackButton({
  since,
  words,
  takeBack,
  onResult,
}: {
  /** Since when the step waits: another one can be taken back again. */
  readonly since: string;
  /** What happens then. */
  readonly words: string;
  /** Null while it can't be done. */
  readonly takeBack: TakeBack | null;
  readonly onResult: (result: Awaited<ReturnType<TakeBack>>) => void;
}) {
  const gt = useGT();
  /** Since when the step waits that the open question is about, and the one that was taken back. */
  const [asked, setAsked] = useState<string | null>(null);
  const [taken, setTaken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Two clicks can arrive before the button is drawn disabled.
  const inFlight = useRef(false);
  const confirm = () => {
    if (takeBack === null || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setAsked(null);
    void takeBack().then((result) => {
      inFlight.current = false;
      setBusy(false);
      if (result._tag === "Success") setTaken(since);
      onResult(result);
    });
  };
  return (
    <>
      <HarnessPillButton
        className="h-6.5 px-3"
        disabled={busy || takeBack === null || taken === since}
        aria-busy={busy}
        onClick={() => setAsked(since)}
      >
        {gt`Don't put it live yet`}
      </HarnessPillButton>
      <AlertDialog open={asked === since} onOpenChange={(open) => open || setAsked(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Don't put it live yet?`}</AlertDialogTitle>
            <AlertDialogDescription>{words}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {gt`Let it go live`}
            </AlertDialogClose>
            <Button disabled={takeBack === null} onClick={confirm}>
              {gt`Don't put it live`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * How the live step on another computer stands, and the owner's way to stop one that still waits.
 * It stays mounted without a step: what the server says of it is mostly about one that has gone.
 */
export function LiveStepNotice({
  test: { liveStep, question, record },
  step,
  takeBack,
  off,
}: {
  readonly test: Pick<HarnessTest, "liveStep" | "question" | "record">;
  readonly step: TestCard["liveStep"];
  /** Null while it can't be done; `off` then says why. */
  readonly takeBack: TakeBack | null;
  readonly off: string | null;
}) {
  const m = useMessages();
  const [error, setError] = useState<string | null>(null);
  /** What the server said when it was taken back, until another step waits. */
  const [said, setSaid] = useState<{ readonly text: string; readonly of: string } | null>(null);
  const since = liveStep?.since ?? null;
  if (said !== null && since !== null && since !== said.of) setSaid(null);
  // Asked again, or live, there is nothing left of it to say.
  const refusal = question === null && record?.live == null ? error : null;
  const word = question === null && step === null ? (said?.text ?? null) : null;
  if (step === null && refusal === null && word === null) return null;
  return (
    <div className="flex flex-col items-start gap-2.5">
      {step === null ? null : <TestNotice {...step} />}
      {step?.takeBack === undefined || since === null ? null : (
        <>
          <TakeBackButton
            since={since}
            words={step.takeBack}
            takeBack={takeBack}
            onResult={(result) => {
              setError(result._tag === "Success" ? null : atomCommandFailureMessage(result, m));
              const text = result._tag === "Success" ? result.value.said : undefined;
              setSaid(text === undefined ? null : { text, of: since });
            }}
          />
          {takeBack === null && off !== null ? <p className="text-xs text-warning">{off}</p> : null}
        </>
      )}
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
