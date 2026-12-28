import type {
  HarnessBoardUnit,
  HarnessTicketBoard,
  HarnessUnitColumn,
} from "@t3tools/contracts/harnessTools";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { Dot, ErrorLine, HarnessPage, Muted, PageHeading } from "./HarnessPage";
import { useHarnessRead } from "./harnessSource";

const COLUMNS: ReadonlyArray<HarnessUnitColumn> = ["working", "parked", "done", "merged"];
const COLUMN_DOT = {
  working: "primary",
  parked: "warning",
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
  const all = boards.status === "ready" ? boards.data : [];
  const active = all.filter(isActive);
  const shown = showAll ? all : active;
  const unitCount = shown.reduce((sum, board) => sum + board.units.length, 0);

  return (
    <HarnessPage
      title={gt`Units board`}
      subtitle={gt`${{ coordinators: active.length }} active coordinators · ${{ units: unitCount }} units`}
    >
      <PageHeading
        title={gt`Units board`}
        description={gt`Units move by themselves: working, parked, done, merged. Units in their own worktree run in parallel.`}
        actions={
          <div
            role="radiogroup"
            aria-label={gt`Which tickets`}
            className="flex gap-0.5 rounded-lg bg-secondary p-0.5 text-xs"
          >
            {[
              { all: false, label: gt`Active ${{ count: active.length }}` },
              { all: true, label: gt`All ${{ count: all.length }}` },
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
        }
      />
      {boards.status === "failed" ? <ErrorLine>{boards.error.message}</ErrorLine> : null}
      {boards.status === "ready" && shown.length === 0 ? (
        <Muted>{gt`No units are running.`}</Muted>
      ) : null}
      {shown.map((board, index) => (
        <section
          key={board.ticket}
          className={cn("flex flex-col gap-2", index > 0 && "border-t border-border pt-4")}
        >
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-harness-nav font-medium text-accent-text">
              {board.ticket}
            </span>
            <span className="grow" />
          </div>
          <div className="flex gap-2.5">
            {COLUMNS.map((column) => (
              <BoardColumn
                key={column}
                column={column}
                units={board.units.filter((unit) => unit.column === column)}
              />
            ))}
          </div>
        </section>
      ))}
    </HarnessPage>
  );
}

function BoardColumn(props: {
  readonly column: HarnessUnitColumn;
  readonly units: ReadonlyArray<HarnessBoardUnit>;
}) {
  const gt = useGT();
  const { column, units } = props;
  const label = {
    working: gt`Working · ${{ count: units.length }}`,
    parked: gt`Parked · ${{ count: units.length }}`,
    done: gt`Done · ${{ count: units.length }}`,
    merged: gt`Merged · ${{ count: units.length }}`,
  }[column];
  const empty = {
    working: gt`Nothing working`,
    parked: gt`No questions`,
    done: gt`Nothing to merge`,
    merged: gt`Nothing merged yet`,
  }[column];
  return (
    <div className="flex grow basis-0 flex-col gap-1.5">
      <p className="flex items-center gap-1.5 px-0.5 text-2xs leading-3.5 font-medium text-label-secondary">
        <Dot tone={COLUMN_DOT[column]} />
        {label}
      </p>
      {units.length === 0 ? (
        <div className="flex h-14 items-center justify-center rounded-harness-card border border-dashed border-border text-xs text-label-tertiary">
          {empty}
        </div>
      ) : (
        units.map((unit) =>
          column === "merged" ? (
            <div
              key={unit.id}
              className="flex flex-col gap-0.5 rounded-harness-card bg-muted p-2.5"
            >
              <p className="text-harness-nav text-label-secondary">{unit.title}</p>
              <UnitPlace unit={unit} />
            </div>
          ) : (
            <div
              key={unit.id}
              className={cn(
                "flex flex-col gap-1 rounded-harness-card border p-2.5",
                column === "parked" ? "border-warning/40" : "border-border",
              )}
            >
              <p className="text-harness-nav font-medium text-label-primary">{unit.title}</p>
              <UnitPlace unit={unit} />
              <p
                className={cn(
                  "text-xs",
                  column === "parked" ? "text-warning" : "text-label-secondary",
                )}
              >
                {unit.note}
              </p>
              {column === "parked" ? (
                <Link to="/waiting" className="text-xs font-medium text-accent-text">
                  {gt`Answer in Waiting on you`}
                </Link>
              ) : null}
            </div>
          ),
        )
      )}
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
