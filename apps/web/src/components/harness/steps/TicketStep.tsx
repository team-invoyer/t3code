import {
  isLiveBroken,
  rowStep,
  stepCopy,
  waitsForOwner,
} from "@t3tools/client-runtime/harness/step-copy";
import { type HarnessChatStep, type HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { useGT, useLocale, useMessages } from "gt-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

/** "You: allow a command": the owner's step as every list of tickets and units words it. */
export function useOwnersStepText(): (step: HarnessNextStep) => string {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  return (step) => {
    const { title, short } = stepCopy(step, m);
    const text = step.kind === "ask" ? short : title;
    // English goes on in lower case after "You:"; other languages keep their own capitals.
    const goesOn = locale.startsWith("en") && /^[A-Z][a-z]/u.test(text);
    return gt`You: ${{ step: goesOn ? text[0]!.toLowerCase() + text.slice(1) : text }}`;
  };
}

/** What comes next in a ticket's chat, in the words of its bar. */
export function TicketStep({
  chat,
  className,
}: {
  readonly chat: HarnessChatStep | null;
  readonly className: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const ownersText = useOwnersStepText();
  const waits = chat !== null && waitsForOwner(chat);
  const broken = chat !== null && isLiveBroken(chat.step);
  const text =
    chat === null
      ? null
      : chat.asideUntil !== null
        ? gt`Put aside`
        : waits
          ? ownersText(chat.step)
          : rowStep(chat.step, m);
  const line = (
    <span
      className={cn(
        "shrink-0 truncate text-xs",
        broken
          ? "font-medium text-destructive"
          : waits
            ? "font-medium text-warning"
            : "text-label-secondary",
        className,
      )}
      data-harness-ticket-step={chat?.step.kind ?? ""}
    >
      {text}
    </span>
  );
  if (text === null) return line;
  return (
    <Tooltip>
      <TooltipTrigger render={line} />
      <TooltipPopup className="max-w-100 whitespace-normal">{text}</TooltipPopup>
    </Tooltip>
  );
}
