import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { HarnessPillButton } from "./HarnessPillButton";
import type { HarnessSessionInfo } from "./sessionData";

export function ShippingBar({
  shipping,
  onAction,
}: {
  readonly shipping: NonNullable<HarnessSessionInfo["shipping"]>;
  readonly onAction?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2 text-xs"
      data-harness-shipping-bar=""
    >
      <ul aria-label={gt`Shipping gates`} className="flex shrink-0 items-center gap-3">
        {shipping.gates.map((gate) => (
          <li
            key={gate.label}
            data-done={gate.done}
            className={cn(gate.done ? "text-label-primary" : "text-label-tertiary")}
          >
            {gate.done ? <span className="text-success">✓</span> : "○"} {gate.label}
          </li>
        ))}
      </ul>
      <p className="min-w-0 grow basis-75 text-label-secondary">{shipping.waiting}</p>
      {shipping.action ? (
        <HarnessPillButton tone="primary" disabled={onAction === undefined} onClick={onAction}>
          {shipping.action}
        </HarnessPillButton>
      ) : null}
    </div>
  );
}
