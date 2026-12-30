import type { HarnessTestState } from "@t3tools/contracts/harnessTests";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { MergeButton } from "./MergeButton";
import type { HarnessSessionInfo, ThreadMerge } from "./sessionData";

const CONFIRMED: ReadonlyArray<HarnessTestState> = ["accepted", "live", "liveOwed", "liveBad"];

/** Part 3 gates from the Invoyer stage and the thread's pull request; shown only with a PR. */
export function ShippingBar({
  stage,
  testState,
  pullRequest,
  merge,
}: {
  readonly stage: number;
  /** The ticket's newest test; undefined without one, and then the stage says whether it passed. */
  readonly testState: HarnessTestState | null | undefined;
  readonly pullRequest: NonNullable<HarnessSessionInfo["pullRequest"]>;
  /** Set while the chat's question holds the next-step bar and the pull request can be merged. */
  readonly merge: ThreadMerge | null;
}) {
  const gt = useGT();
  const merged = pullRequest.state === "merged";
  const confirmed =
    testState === undefined
      ? stage >= 9 && stage <= 12
      : testState !== null && CONFIRMED.includes(testState);
  // Until this one is merged, a stage further on speaks of the ticket's pull request before it.
  const gates = [
    { label: gt`Testing confirmed`, done: confirmed },
    { label: gt`PR #${{ number: pullRequest.number }}`, done: true },
    { label: gt`Merged`, done: merged },
    { label: gt`Deployed`, done: merged && (stage === 11 || stage === 12) },
    { label: gt`Verified live`, done: merged && stage === 12 },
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
      {merge === null ? null : <MergeButton {...merge} className="ms-auto" />}
    </div>
  );
}
