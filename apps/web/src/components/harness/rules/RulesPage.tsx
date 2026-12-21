import { T, useGT } from "gt-react";
import { createContext, useContext } from "react";

import { cn } from "~/lib/utils";

import type { HarnessDataState } from "../accounts/harnessAccountsClient";
import { HarnessNotice, HarnessPage } from "../accounts/HarnessParts";

/** One hook (or Claude's own check) and what it refused over the report window. */
export interface HarnessRuleRow {
  readonly rule: string;
  /** The hook file, or null for checks that are not the owner's hooks. */
  readonly source: string | null;
  readonly refuses: string;
  readonly count: number;
  readonly reason: string;
  readonly help: string;
  /** `ownerCall` marks a rule whose refusals ask for the owner's decision. */
  readonly helpTone: "fine" | "ownerCall" | "context";
}

export interface HarnessRulesReport {
  readonly days: number;
  readonly refusals: number;
  readonly passedWithoutYou: number;
  readonly rows: ReadonlyArray<HarnessRuleRow>;
}

/**
 * Read-only: Harness never edits the owner's hooks.
 * @public Provided once the U13 P1 refusal-log source is wired.
 */
export const HarnessRulesReportContext = createContext<HarnessDataState<HarnessRulesReport>>({
  kind: "unwired",
});

const HELP_TONE: Record<HarnessRuleRow["helpTone"], string> = {
  fine: "text-success",
  ownerCall: "font-semibold text-warning",
  context: "text-label-tertiary",
};

/** 09 Rules & gates. */
export function RulesPage() {
  const gt = useGT();
  const state = useContext(HarnessRulesReportContext);
  const report = state.kind === "ready" ? state.value : null;
  return (
    <HarnessPage
      title={gt`Rules & gates`}
      subtitle={
        report
          ? gt`Read-only · last ${{ days: report.days }} days · Resolver never edits your hooks`
          : gt`Read-only · Resolver never edits your hooks`
      }
    >
      <div className="flex items-center gap-6 pb-3">
        <p className="grow text-lg/6 font-semibold text-label-primary">
          <T>What got refused, and why</T>
        </p>
        {report ? (
          <>
            <p className="flex shrink-0 items-baseline gap-1.5">
              <span className="font-mono text-lg/6 font-semibold text-label-primary">
                {report.refusals}
              </span>
              <span className="text-label-secondary">
                {gt`refusals, ${{ days: report.days }} days`}
              </span>
            </p>
            <p className="flex shrink-0 items-baseline gap-1.5">
              <span
                className={cn(
                  "font-mono text-lg/6 font-semibold",
                  report.passedWithoutYou === 0 ? "text-success" : "text-destructive",
                )}
              >
                {report.passedWithoutYou}
              </span>
              <span className="text-label-secondary">
                <T>gates passed without you</T>
              </span>
            </p>
          </>
        ) : null}
      </div>
      {state.kind === "unwired" ? (
        <HarnessNotice>
          <T>This server does not report hook refusals yet.</T>
        </HarnessNotice>
      ) : state.kind === "failed" ? (
        <HarnessNotice>{state.detail}</HarnessNotice>
      ) : report === null ? (
        <HarnessNotice>
          <T>Reading hook refusals…</T>
        </HarnessNotice>
      ) : (
        <div className="flex flex-col rounded-harness-card border border-border px-3">
          <div className="flex h-7 shrink-0 items-center gap-4 border-b border-border text-2xs/3.5 font-medium text-label-secondary">
            <span className="w-42 shrink-0">
              <T>Rule</T>
            </span>
            <span className="grow">
              <T>Refuses</T>
            </span>
            <span className="w-11 shrink-0 text-right">{gt`${{ days: report.days }} days`}</span>
            <span className="w-62 shrink-0">
              <T>Most common reason</T>
            </span>
            <span className="w-57.5 shrink-0">
              <T>What would help</T>
            </span>
          </div>
          {report.rows.map((row) => (
            <div
              key={row.rule}
              className={cn(
                "flex h-11 shrink-0 items-center gap-4 border-b border-border last:border-b-0",
                row.source === null && "-mx-3 rounded-b-lg bg-muted px-3",
              )}
            >
              <div className="flex w-42 shrink-0 flex-col">
                <span className="text-harness-nav font-semibold text-label-primary">
                  {row.rule}
                </span>
                <span
                  className={cn(
                    "text-2xs/3.5 text-label-tertiary",
                    row.source !== null && "font-mono",
                  )}
                >
                  {row.source ?? gt`not your hooks`}
                </span>
              </div>
              <span className="grow text-label-primary">{row.refuses}</span>
              <span
                className={cn(
                  "w-11 shrink-0 text-right font-mono font-semibold",
                  row.helpTone === "ownerCall" ? "text-warning" : "text-label-primary",
                )}
              >
                {row.count}
              </span>
              <span className="w-62 shrink-0 text-label-secondary">{row.reason}</span>
              <span className={cn("w-57.5 shrink-0", HELP_TONE[row.helpTone])}>{row.help}</span>
            </div>
          ))}
        </div>
      )}
    </HarnessPage>
  );
}
