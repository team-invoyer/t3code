import { unitNote, unitState } from "@t3tools/client-runtime/harness/ticket-detail";
import { stepCopy } from "@t3tools/client-runtime/harness/step-copy";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import type { HarnessUnitRow } from "@t3tools/contracts/harnessUnits";
import { T, useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";

const PILL: Record<ReturnType<typeof unitState>, string> = {
  merged: "bg-success-subtle text-success",
  working: "bg-accent-subtle text-accent-text",
  parked: "bg-destructive-subtle text-destructive",
  done: "bg-secondary text-label-secondary",
  stopped: "bg-secondary text-label-secondary",
};

export function TicketUnitsList(props: {
  readonly units: ReadonlyArray<HarnessUnitRow>;
  /** What a unit's own chat asks the owner, by unit id. */
  readonly asking: ReadonlyMap<string, HarnessNextStep>;
}) {
  const gt = useGT();
  const m = useMessages();
  const pill = (unit: HarnessUnitRow) => {
    switch (unitState(unit)) {
      case "merged":
        return gt`Merged`;
      case "working":
        return gt({ context: "unit state" })`Coding`;
      case "stopped":
        return gt({ context: "state of a session" })`Stopped`;
      case "done":
        return gt({ context: "unit state" })`Done`;
      case "parked":
        return unit.parked.length > 0
          ? gt`Parked · ${{ count: unit.parked.length }}`
          : gt({ context: "unit state" })`Parked`;
    }
  };
  if (props.units.length === 0) return null;
  return (
    <section className="flex flex-col gap-2 pt-4" aria-label={gt`Units`}>
      <T>
        <h2 className="text-harness-nav leading-4 font-semibold text-label-primary">Units</h2>
      </T>
      <ul className="flex flex-col rounded-harness-card border border-border px-3">
        {props.units.map((unit) => {
          const ask = props.asking.get(unit.id);
          const note = ask === undefined ? unitNote(unit) : stepCopy(ask, m).title;
          return (
            <li
              key={unit.id}
              className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border last:border-b-0"
              data-unit-column={unitState(unit)}
            >
              <span
                className={cn(
                  "flex w-21 shrink-0 justify-center rounded-md text-2xs font-medium",
                  ask === undefined ? PILL[unitState(unit)] : "bg-warning-subtle text-warning",
                )}
              >
                {ask === undefined ? pill(unit) : gt`Needs you`}
              </span>
              <p className="min-w-0 grow truncate text-xs text-label-primary">
                {unit.title}
                {unit.repository ? (
                  <span className="text-label-secondary">
                    {" · "}
                    <span className="font-mono">{unit.repository}</span>
                  </span>
                ) : null}
                {note === null ? null : (
                  <span className="text-label-secondary">{` · ${note}`}</span>
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
