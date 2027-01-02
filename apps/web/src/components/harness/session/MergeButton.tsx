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
import { steady } from "~/lib/steadyPresses";
import { cn } from "~/lib/utils";

import { NamedText } from "../NamedText";
import { TicketName } from "../TicketName";
import { HarnessPillButton } from "./HarnessPillButton";
import type { HeadOutcome, ThreadMerge } from "./sessionData";

/** What the dialog shows, and what the owner's click approves: neither changes while it is open. */
interface Shown {
  readonly pullRequest: ThreadMerge["pullRequest"];
  readonly head: HeadOutcome | null;
}

const NAME = "font-mono text-label-primary";

/**
 * The owner's Merge, which asks once more before it merges. No wrap-up label or agent reaches
 * this: a wrap-up button that reads "Merge" only sends that word.
 */
export function MergeButton({
  ticket,
  pullRequest,
  readHead,
  merge,
  tone = "primary",
  className,
  disabled = false,
}: ThreadMerge & {
  readonly tone?: "primary" | "outline";
  readonly className?: string | undefined;
  /** The chat's computer is not connected, also once the dialog is open. */
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<Shown>({ pullRequest, head: null });
  const [state, setState] = useState<"ready" | "merging" | "merged">("ready");
  // Two clicks can arrive before the button is drawn disabled.
  const inFlight = useRef(false);
  const busy = state === "merging";
  const { head } = shown;
  const { number } = shown.pullRequest;
  const ask = () => {
    const asked: Shown = { pullRequest, head: null };
    setShown(asked);
    setOpen(true);
    void readHead(pullRequest.number).then((answer) =>
      // An answer for a dialog that was closed since says nothing about this one.
      setShown((current) => (current === asked ? { ...asked, head: answer } : current)),
    );
  };
  const confirm = () => {
    if (inFlight.current || !head?.ok) return;
    inFlight.current = true;
    setState("merging");
    const { ok: _, ...now } = head;
    void merge({ number, ...now }).then((outcome) => {
      setState(outcome.ok ? "merged" : "ready");
      setOpen(false);
      if (!outcome.ok) {
        inFlight.current = false;
        toastManager.add({
          type: outcome.waits ? "info" : "error",
          title: outcome.waits
            ? gt`PR #${{ number }} waits for its checks`
            : gt`Could not merge PR #${{ number }}`,
          description: outcome.message,
        });
      } else if (!outcome.told) {
        toastManager.add({
          type: "warning",
          title: gt`PR #${{ number }} is merged, but its chat does not know`,
          description: gt`Write to the chat, so that it goes on with shipping.`,
        });
      }
    });
  };
  return (
    <>
      <HarnessPillButton
        tone={tone}
        className={className}
        disabled={disabled || state !== "ready"}
        onClick={ask}
      >
        {state === "merged" ? gt`Merged` : gt`Merge`}
      </HarnessPillButton>
      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Merge PR #${{ number }}?`}</AlertDialogTitle>
            <TicketName {...ticket} />
            <AlertDialogDescription>
              <T>
                Merging also approves the pull request, and may deploy production on some projects.
              </T>
            </AlertDialogDescription>
            <p
              className={cn(
                "text-xs wrap-anywhere",
                head?.ok === false && !head.waits ? "text-destructive" : "text-label-secondary",
              )}
              role="status"
              data-harness-merge-head=""
            >
              {head === null ? (
                gt`Reading the latest commit…`
              ) : head.ok ? (
                <T>
                  Commit{" "}
                  <span className={NAME}>
                    <Var>{head.headSha.slice(0, 8)}</Var>
                  </span>{" "}
                  into{" "}
                  <span className={NAME}>
                    <Var>
                      <NamedText text={head.baseBranch} />
                    </Var>
                  </span>{" "}
                  of{" "}
                  <span className={NAME}>
                    <Var>
                      <NamedText
                        text={[
                          ...(head.host === "github.com" ? [] : [head.host]),
                          head.repository,
                        ].join("/")}
                      />
                    </Var>
                  </span>
                </T>
              ) : (
                head.message
              )}
            </p>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />} disabled={busy}>
              {gt`Cancel`}
            </AlertDialogClose>
            <Button
              {...steady(head?.ok === true ? `${number} ${head.headSha}` : "")}
              onClick={confirm}
              disabled={disabled || busy || !head?.ok}
            >
              {gt`Merge`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
