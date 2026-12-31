import { unitNote, unitState } from "@t3tools/client-runtime/harness/ticket-detail";
import { askingUnits } from "@t3tools/client-runtime/harness/status-list";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import type { HarnessBoardUnit, HarnessTicketBoard } from "@t3tools/contracts/harnessTools";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";

import { useChosenComputerId } from "../computers";
import { useChatSteps } from "../steps/nextSteps";
import { useOwnersStepText } from "../steps/TicketStep";
import { Dot, ErrorLine, HarnessPage, Muted } from "./HarnessPage";
import { useHarnessRead } from "./harnessSource";

type Column = ReturnType<typeof unitState>;
const COLUMNS: ReadonlyArray<Column> = ["working", "parked", "stopped", "done", "merged"];
const COLUMN_DOT = {
  working: "primary",
  parked: "warning",
  stopped: "muted",
  done: "success",
  merged: "muted",
} as const;

/** A ticket is active while any unit has not been merged yet. */
const isActive = (board: HarnessTicketBoard) =>
  board.units.some((unit) => unit.column !== "merged");

/** T2: units move by themselves; this screen only shows where each one is. */
export function UnitsBoardScreen() {
  const gt = useGT();
  const [boards] = useHarnessRead("board", (read) => read.board());
  const [showAll, setShowAll] = useState(false);
  const chosen = useChosenComputerId();
  const shells = useQuietThreadShells();
  const steps = useChatSteps();
  const all = boards.status === "ready" ? boards.data : [];
  const active = all.filter(isActive);
  const shown = showAll ? all : active;

  return (
    <HarnessPage title={gt`Units board`}>
      {active.length === all.length ? null : (
        <div
          role="radiogroup"
          aria-label={gt`Which tickets`}
          className="flex shrink-0 gap-0.5 self-end rounded-lg bg-secondary p-0.5 text-xs whitespace-nowrap"
        >
          {[
            { all: false, label: gt({ context: "tickets with units at work" })`Active` },
            { all: true, label: gt`All` },
          ].map((option) => (
            <button
              key={String(option.all)}
              type="button"
              role="radio"
              aria-checked={showAll === option.all}
              className={cn(
                "cursor-pointer rounded-md px-2.5 py-0.75",
                showAll === option.all
                  ? "border border-border bg-card font-semibold text-label-primary"
                  : "text-label-secondary",
              )}
              onClick={() => setShowAll(option.all)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {boards.status === "failed" ? <ErrorLine>{boards.error.message}</ErrorLine> : null}
      {boards.status === "ready" && shown.length === 0 ? (
        <Muted>{gt`No units running`}</Muted>
      ) : null}
      {shown.map((board, index) => {
        const asking = askingUnits(board, chosen, { shells, steps });
        return (
          <section
            key={board.ticket}
            className={cn("flex flex-col gap-2", index > 0 && "border-t border-border pt-4")}
          >
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-harness-nav font-medium text-accent-text">
                {board.ticket}
              </span>
            </div>
            <div className="flex gap-2.5">
              {COLUMNS.map((column) => {
                const units = board.units.filter((unit) => unitState(unit) === column);
                // The others are the way a unit goes; most never stop.
                if (column === "stopped" && units.length === 0) return null;
                return <BoardColumn key={column} column={column} units={units} asking={asking} />;
              })}
            </div>
          </section>
        );
      })}
    </HarnessPage>
  );
}

function BoardColumn(props: {
  readonly column: Column;
  readonly units: ReadonlyArray<HarnessBoardUnit>;
  /** What a unit's own chat asks the owner, by unit id. */
  readonly asking: ReadonlyMap<string, HarnessNextStep>;
}) {
  const gt = useGT();
  const ownersText = useOwnersStepText();
  const { column, units, asking } = props;
  const name = {
    working: gt({ context: "unit state" })`Working`,
    parked: gt({ context: "unit state" })`Parked`,
    stopped: gt({ context: "state of a session" })`Stopped`,
    done: gt({ context: "unit state" })`Done`,
    merged: gt`Merged`,
  }[column];
  return (
    <div className="flex grow basis-0 flex-col gap-1.5">
      <p className="flex items-center gap-1.5 px-0.5 text-2xs leading-3.5 font-medium text-label-secondary">
        <Dot tone={COLUMN_DOT[column]} />
        {units.length === 0 ? name : `${name} · ${units.length}`}
      </p>
      {units.map((unit) => {
        const ask = asking.get(unit.id);
        const note = ask === undefined ? unitNote(unit) : ownersText(ask);
        const waits = column === "parked" || ask !== undefined;
        return column === "merged" && !waits ? (
          <div key={unit.id} className="flex flex-col gap-0.5 rounded-harness-card bg-muted p-2.5">
            <p className="text-harness-nav text-label-secondary">{unit.title}</p>
            <UnitPlace unit={unit} />
          </div>
        ) : (
          <div
            key={unit.id}
            className={cn(
              "flex flex-col gap-1 rounded-harness-card border p-2.5",
              waits ? "border-warning/40" : "border-border",
            )}
            data-harness-unit={unit.id}
          >
            <p className="text-harness-nav font-medium text-label-primary">{unit.title}</p>
            <UnitPlace unit={unit} />
            {note === null ? null : (
              <p className={cn("text-xs", waits ? "text-warning" : "text-label-secondary")}>
                {note}
              </p>
            )}
            {waits ? (
              <Link to="/waiting" className="text-xs font-medium text-accent-text">
                {gt`Answer in Waiting on you`}
              </Link>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The repository, where the project has several, and the branch. */
function UnitPlace({ unit }: { readonly unit: HarnessBoardUnit }) {
  const place = [unit.repository, unit.branch].filter(Boolean).join(" · ");
  return place === "" ? null : (
    <p className="font-mono text-2xs leading-3.5 text-label-tertiary">{place}</p>
  );
}
