import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";

import type { SmokeRun } from "./smokeRunsModel";

const STATE_TEXT: Record<SmokeRun["state"], string> = {
  waitsOnYou: "text-accent-text",
  needsProdPass: "text-accent-text",
  staleTree: "text-warning",
  blocked: "text-warning",
  confirmed: "text-success",
};

export function SmokeRunsView({ runs }: { readonly runs: ReadonlyArray<SmokeRun> }) {
  const gt = useGT();
  const navigate = useNavigate();
  const kindLabel: Record<SmokeRun["kind"], string> = {
    local: gt`Local · Chrome`,
    production: gt`Production`,
    operational: gt`Operational`,
  };
  const stateLabel = (run: SmokeRun) => {
    switch (run.state) {
      case "waitsOnYou":
        return gt`${{ step: run.stateNote ?? "" }} waits on you`;
      case "needsProdPass":
        return gt`Needs prod-smoke-pass`;
      case "staleTree":
        return gt`Unfinished · stale tree`;
      case "blocked":
        return run.stateNote === null ? gt`Blocked` : gt`Blocked · ${{ reason: run.stateNote }}`;
      case "confirmed":
        return gt`PASS · you confirmed`;
    }
  };
  const actionLabel = (run: SmokeRun) =>
    run.state === "waitsOnYou"
      ? gt`Open step`
      : run.state === "confirmed"
        ? run.kind === "production"
          ? gt`Evidence`
          : gt`Packet`
        : gt`Open in chat`;
  const open = (run: SmokeRun) =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(run.thread) });

  return (
    <>
      <div className="flex flex-col rounded-harness-card border border-border px-3" role="table">
        <div
          role="row"
          className="flex h-7 shrink-0 items-center gap-3 border-b border-border text-2xs font-medium text-label-secondary"
        >
          <p role="columnheader" className="w-22.5 shrink-0">
            <T>Run</T>
          </p>
          <p role="columnheader" className="grow">
            <T>Ticket</T>
          </p>
          <p role="columnheader" className="w-27.5 shrink-0">
            <T>Kind</T>
          </p>
          <p role="columnheader" className="w-37.5 shrink-0">
            <T>Your answers</T>
          </p>
          <p role="columnheader" className="w-37.5 shrink-0">
            <T>State</T>
          </p>
          <p role="columnheader" className="w-22.5 shrink-0">
            <T>Tree</T>
          </p>
          <p className="w-27.5 shrink-0" />
        </div>
        {runs.map((run) => {
          const done = run.steps === 0 ? 0 : Math.round((run.passed / run.steps) * 100);
          const warn = run.state === "staleTree" || run.state === "blocked";
          return (
            <div
              key={run.run}
              role="row"
              className="flex h-9 shrink-0 items-center gap-3 border-b border-border last:border-b-0"
              data-harness-smoke-run={run.run}
            >
              <p role="cell" className="w-22.5 shrink-0 font-mono text-2xs text-label-secondary">
                {run.run}
              </p>
              <div role="cell" className="flex min-w-0 grow items-baseline gap-2">
                <p className="shrink-0 font-mono text-xs font-medium text-accent-text">
                  {run.ticket}
                </p>
                <p className="min-w-0 truncate text-2xs text-label-tertiary">{run.note}</p>
              </div>
              <p role="cell" className="w-27.5 shrink-0 text-xs text-label-primary">
                {kindLabel[run.kind]}
              </p>
              <div role="cell" className="flex w-37.5 shrink-0 items-center gap-2">
                <div className="flex h-1 w-20 shrink-0 rounded-xs bg-secondary">
                  <div
                    className={cn("h-1 rounded-xs", warn ? "bg-warning" : "bg-success")}
                    style={{ width: `${done}%` }}
                  />
                </div>
                <p className="font-mono text-2xs text-label-secondary">{`${run.passed}/${run.steps}`}</p>
              </div>
              <p
                role="cell"
                className={cn("w-37.5 shrink-0 text-xs font-medium", STATE_TEXT[run.state])}
              >
                {stateLabel(run)}
              </p>
              <p
                role="cell"
                className={cn(
                  "w-22.5 shrink-0 font-mono text-2xs",
                  run.state === "staleTree"
                    ? "text-label-tertiary line-through"
                    : "text-label-secondary",
                )}
              >
                {run.tree}
              </p>
              <div role="cell" className="flex w-27.5 shrink-0 justify-end">
                <Button
                  size="xs"
                  variant={
                    run.state === "waitsOnYou"
                      ? "default"
                      : run.state === "confirmed"
                        ? "ghost"
                        : "outline"
                  }
                  onClick={() => open(run)}
                >
                  {actionLabel(run)}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-label-secondary">
        <T>
          A run passes only when you answered Pass on every planned step of the current tree. Runs
          left half-way stay listed here instead of getting lost.
        </T>
      </p>
    </>
  );
}
