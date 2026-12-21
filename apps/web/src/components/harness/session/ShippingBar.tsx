import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import type { HarnessSessionInfo } from "./sessionData";

/** Part 3 gates from the Invoyer stage and the thread's pull request; shown only with a PR. */
export function ShippingBar({
  stage,
  pullRequest,
}: {
  readonly stage: number;
  readonly pullRequest: NonNullable<HarnessSessionInfo["pullRequest"]>;
}) {
  const gt = useGT();
  const gates = [
    { label: gt`Testing confirmed`, done: stage >= 9 && stage <= 12 },
    { label: gt`PR #${{ number: pullRequest.number }}`, done: true },
    { label: gt`Merged`, done: pullRequest.state === "merged" },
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
    </div>
  );
}
