import type { TestTone } from "@t3tools/client-runtime/harness/test-card";
import type { HarnessTestCheckState } from "@t3tools/contracts/harnessTests";

import { cn } from "~/lib/utils";

const BLOCK: Record<HarnessTestCheckState, string> = {
  passed: "bg-success",
  testing: "bg-primary",
  fixing: "bg-warning",
  waiting: "bg-border",
};

export const TONE_TEXT: Record<TestTone, string> = {
  good: "text-success",
  warning: "text-warning",
  now: "text-accent-text",
  bad: "text-destructive",
  plain: "text-label-primary",
};

export const DOT: Record<TestTone, string> = {
  good: "bg-success",
  warning: "bg-warning",
  now: "bg-primary",
  bad: "bg-destructive",
  plain: "bg-label-tertiary",
};

/** One block per check. The words beside it say the same, so it is no news to a screen reader. */
export function CheckBar({
  bar,
  className,
}: {
  readonly bar: ReadonlyArray<HarnessTestCheckState>;
  readonly className?: string;
}) {
  return (
    <div aria-hidden className={cn("flex", className)} data-harness-check-bar="">
      {bar.map((state, place) => (
        // oxlint-disable-next-line react/no-array-index-key -- the blocks are told apart by their place only
        <div key={place} className={cn("h-2 min-w-0 grow rounded-xs", BLOCK[state])} />
      ))}
    </div>
  );
}
