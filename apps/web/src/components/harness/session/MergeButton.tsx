import { T, useGT, Var } from "gt-react";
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
import { toastManager } from "~/components/ui/toast";

import { HarnessPillButton } from "./HarnessPillButton";
import type { ThreadMerge } from "./sessionData";

/**
 * The owner's Merge, which asks once more before it merges. No wrap-up label or agent reaches
 * this: a wrap-up button that reads "Merge" only sends that word.
 */
export function MergeButton({
  pullRequest,
  merge,
  tone = "primary",
  className,
}: ThreadMerge & {
  readonly tone?: "primary" | "outline";
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"ready" | "merging" | "merged">("ready");
  // Two clicks can arrive before the button is drawn disabled.
  const inFlight = useRef(false);
  const busy = state === "merging";
  const confirm = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState("merging");
    void merge().then((outcome) => {
      setState(outcome.ok ? "merged" : "ready");
      setOpen(false);
      if (!outcome.ok) {
        inFlight.current = false;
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
      <HarnessPillButton
        tone={tone}
        className={className}
        disabled={state !== "ready"}
        onClick={() => setOpen(true)}
      >
        {state === "merged" ? gt`Merged` : gt`Merge`}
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
                . Merging also approves the pull request, and may deploy production on some
                projects.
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
