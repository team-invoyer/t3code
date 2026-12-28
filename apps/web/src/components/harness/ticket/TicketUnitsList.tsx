import type { HarnessUnitRow } from "@t3tools/contracts/harnessUnits";
import { T, useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { unitCounts } from "./ticketDetail.logic";

const PILL: Record<HarnessUnitRow["column"], string> = {
  merged: "bg-success-subtle text-success",
  working: "bg-accent-subtle text-accent-text",
  parked: "bg-destructive-subtle text-destructive",
  done: "bg-secondary text-label-secondary",
};

export function TicketUnitsList(props: { readonly units: ReadonlyArray<HarnessUnitRow> }) {
  const gt = useGT();
  const counts = unitCounts(props.units);
  const pill = (unit: HarnessUnitRow) =>
    unit.column === "merged"
      ? gt`Merged`
      : unit.column === "working"
        ? gt({ context: "unit state" })`Coding`
        : unit.column === "done"
          ? gt({ context: "unit state" })`Done`
          : unit.parked.length > 0
            ? gt`Parked · ${{ count: unit.parked.length }}`
            : gt({ context: "unit state" })`Parked`;
  return (
    <section className="flex flex-col gap-2 pt-4" aria-label={gt`Units`}>
      <div className="flex items-baseline gap-2">
        <T>
          <h2 className="text-harness-nav leading-4 font-semibold text-label-primary">Units</h2>
        </T>
        <p className="grow text-xs text-label-secondary">
          {gt`${{ merged: counts.merged }} merged into ticket branch · ${{ working: counts.working }} coding · ${{ parked: counts.parked }} parked`}
        </p>
      </div>
      {props.units.length === 0 ? (
        <T>
          <p className="rounded-harness-card border border-border p-3 text-xs text-label-secondary">
            No units have run for this ticket yet.
          </p>
        </T>
      ) : (
        <ul className="flex flex-col rounded-harness-card border border-border px-3">
          {props.units.map((unit) => (
            <li
              key={unit.id}
              className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border last:border-b-0"
              data-unit-column={unit.column}
            >
              <span
                className={cn(
                  "flex w-21 shrink-0 justify-center rounded-md text-2xs font-medium",
                  PILL[unit.column],
                )}
              >
                {pill(unit)}
              </span>
              <p className="min-w-0 grow truncate text-xs text-label-primary">
                {unit.title}
                {unit.repository ? (
                  <span className="text-label-secondary">
                    {" · "}
                    <span className="font-mono">{unit.repository}</span>
                  </span>
                ) : null}
                <span className="text-label-secondary"> · {unit.note}</span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
