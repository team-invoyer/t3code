import { T, useGT, Var } from "gt-react";
import { useState } from "react";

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
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { HarnessPillButton } from "./HarnessPillButton";
import type { HarnessSessionInfo, MergeOutcome } from "./sessionData";

type SessionPullRequest = NonNullable<HarnessSessionInfo["pullRequest"]>;

/** Merge is offered only on an open PR at 9 Accepted or 10 Ready for shipping. */
const mergeOffered = (stage: number, pullRequest: SessionPullRequest) =>
  (stage === 9 || stage === 10) && pullRequest.state === "open";

function MergeButton({
  pullRequest,
  merge,
}: {
  readonly pullRequest: SessionPullRequest;
  readonly merge: () => Promise<MergeOutcome>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    void merge().then((outcome) => {
      setBusy(false);
      setOpen(false);
      if (!outcome.ok) {
        toastManager.add({
          type: "error",
          title: gt`Could not merge PR #${{ number: pullRequest.number }}`,
          description: outcome.message,
        });
      }
    });
  };
  return (
    <>
      <HarnessPillButton tone="primary" className="ms-auto" onClick={() => setOpen(true)}>
        <T>Merge</T>
      </HarnessPillButton>
      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Merge PR #${{ number: pullRequest.number }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                <span className="font-mono">
                  <Var>{pullRequest.headBranch ?? "?"}</Var>
                </span>{" "}
                into{" "}
                <span className="font-mono">
                  <Var>{pullRequest.baseBranch ?? "?"}</Var>
                </span>
                . Merging may deploy production on some projects.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />} disabled={busy}>
              {gt`Cancel`}
            </AlertDialogClose>
            <Button onClick={confirm} disabled={busy}>
              {gt`Merge`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** Part 3 gates from the Invoyer stage and the thread's pull request; shown only with a PR. */
export function ShippingBar({
  stage,
  pullRequest,
  merge,
}: {
  readonly stage: number;
  readonly pullRequest: SessionPullRequest;
  readonly merge: (() => Promise<MergeOutcome>) | null;
}) {
  const gt = useGT();
  const [mergedHere, setMergedHere] = useState(false);
  const merged = mergedHere || pullRequest.state === "merged";
  const gates = [
    { label: gt`Testing confirmed`, done: stage >= 9 && stage <= 12 },
    { label: gt`PR #${{ number: pullRequest.number }}`, done: true },
    { label: gt`Merged`, done: merged },
    { label: gt`Deployed`, done: stage === 11 || stage === 12 },
    { label: gt`Verified live`, done: stage === 12 },
  ];
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2 text-xs"
      data-harness-shipping-bar=""
    >
      <ul aria-label={gt`Shipping gates`} className="flex shrink-0 items-center gap-3">
        {gates.map((gate) => (
          <li
            key={gate.label}
            data-done={gate.done}
            className={cn(gate.done ? "text-label-primary" : "text-label-tertiary")}
          >
            {gate.done ? <span className="text-success">✓</span> : "○"} {gate.label}
          </li>
        ))}
      </ul>
      {merge !== null && !merged && mergeOffered(stage, pullRequest) ? (
        <MergeButton
          pullRequest={pullRequest}
          merge={async () => {
            const outcome = await merge();
            if (outcome.ok) setMergedHere(true);
            return outcome;
          }}
        />
      ) : null}
      {mergedHere ? (
        <p className="ms-auto font-medium text-success" data-harness-merged="">
          <T>Merged</T>
        </p>
      ) : null}
    </div>
  );
}
