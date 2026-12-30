import type { HarnessSettingsCard } from "@t3tools/contracts/harnessWaiting";
import { T, Var } from "gt-react";

import { Button } from "~/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";

/** Agent-written text: rendered as plain text, never as HTML. */
export function PlainText({ text }: { readonly text: string }) {
  return (
    <p
      className="whitespace-pre-wrap wrap-break-word rounded-harness-card border border-border p-3 text-xs text-label-primary"
      data-harness-card-text=""
    >
      {text}
    </p>
  );
}

export function SettingsDialogBody({
  card,
  busy,
  onApprove,
}: {
  readonly card: HarnessSettingsCard;
  readonly busy: boolean;
  readonly onApprove: () => void;
}) {
  return (
    <DialogPopup className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>
          <T>Claude settings in this folder</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Sessions in <Var>{card.folder}</Var> wait until you approve these hooks and permissions
            as they are now.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {card.sources.map((source) => (
          <div key={source.path} className="flex flex-col gap-1">
            <p className="font-mono text-2xs text-label-secondary">{source.path}</p>
            <PlainText text={source.text} />
          </div>
        ))}
      </DialogPanel>
      <DialogFooter>
        <Button disabled={busy} onClick={onApprove}>
          <T>Approve settings</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
