import type { HarnessQueueStarted } from "@t3tools/contracts/harnessTools";
import { useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import {
  ErrorLine,
  HarnessPage,
  HEAD_ROW,
  ListBox,
  Muted,
  PageHeading,
  PillButton,
  ROW,
  SectionHeading,
  StagePill,
} from "./HarnessPage";
import { todayIsoDate, useHarnessRead, useHarnessSource } from "./harnessSource";

function yesterday(date: string): string {
  const day = new Date(`${date}T12:00:00`);
  day.setDate(day.getDate() - 1);
  return todayIsoDate(day);
}

/** T1: today's ready tickets; ticked ones start unattended only on the owner's Start click. */
export function NightQueueScreen() {
  const gt = useGT();
  const source = useHarnessSource();
  const date = todayIsoDate();
  const [rows, reloadRows] = useHarnessRead(`queue:${date}`, (read) => read.queueRows(date));
  const [runs, reloadRuns] = useHarnessRead(`queueRuns:${date}`, (read) =>
    read.queueRuns([date, yesterday(date)]),
  );
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ReadonlyArray<HarnessQueueStarted>>([]);
  const [error, setError] = useState<string | null>(null);

  const all = rows.status === "ready" ? rows.data : [];
  const ready = all.filter((row) => row.queueable);
  const chosen = [...ticked].filter((code) => ready.some((row) => row.code === code));

  const toggle = (code: string) =>
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });

  const start = () => {
    setBusy(true);
    setError(null);
    source.queueStart(date, chosen).then(
      (started) => {
        setBusy(false);
        setResults(started);
        setTicked(new Set());
        reloadRows();
        reloadRuns();
      },
      (failure: Error) => {
        setBusy(false);
        setError(failure.message);
      },
    );
  };

  const refresh = () => {
    reloadRows();
    reloadRuns();
  };

  return (
    <HarnessPage title={gt`Night queue`} subtitle={gt`Today · ${{ count: all.length }} planned`}>
      <PageHeading
        title={gt`Night queue`}
        description={gt`Runs unattended once its coding start is recorded and a local project is linked.`}
        actions={
          <>
            <PillButton tall onClick={refresh}>
              {gt`Refresh`}
            </PillButton>
            <PillButton tone="primary" tall disabled={busy || chosen.length === 0} onClick={start}>
              <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3" fill="currentColor">
                <path d="M3.5 2V10L10 6L3.5 2Z" />
              </svg>
              {gt`Start ${{ count: chosen.length }} tickets`}
            </PillButton>
          </>
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {results.length > 0 ? (
        <ul role="status" className="flex flex-col gap-0.5 text-xs">
          {results.map((result) => (
            <li
              key={result.code}
              className={result.status === "started" ? "text-success" : "text-warning"}
            >
              <span className="font-mono">{result.code}</span> · {result.reason}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-col gap-2">
        <SectionHeading
          title={gt`From today's plan`}
          note={gt`${{ ready: ready.length }} of ${{ count: all.length }} ready to run · stage 5–6 with coding start recorded`}
        />
        {rows.status === "failed" ? <ErrorLine>{rows.error.message}</ErrorLine> : null}
        {rows.status === "ready" && all.length === 0 ? (
          <Muted>{gt`No tasks planned today.`}</Muted>
        ) : null}
        {all.length > 0 ? (
          <ListBox>
            <div className={HEAD_ROW}>
              <span className="w-4 shrink-0" />
              <span className="w-26 shrink-0">{gt`Ticket`}</span>
              <span className="grow">{gt`Title · why`}</span>
              <span className="w-35 shrink-0">{gt`Project`}</span>
              <span className="w-33 shrink-0">{gt`Stage`}</span>
            </div>
            {all.map((row) => (
              <div key={row.code} className={ROW}>
                {row.queueable ? (
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 cursor-pointer accent-primary"
                    aria-label={gt`Queue ${{ code: row.code }}`}
                    checked={ticked.has(row.code)}
                    onChange={() => toggle(row.code)}
                  />
                ) : (
                  <span className="flex w-4 shrink-0 justify-center">
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-input" />
                  </span>
                )}
                <span
                  className={cn(
                    "w-26 shrink-0 font-mono text-xs font-medium",
                    row.queueable ? "text-accent-text" : "text-label-secondary",
                  )}
                >
                  {row.code}
                </span>
                <span className="flex min-w-0 grow items-baseline gap-2 overflow-hidden">
                  <span
                    className={cn(
                      "shrink-0 text-harness-nav",
                      row.queueable ? "text-label-primary" : "text-label-secondary",
                    )}
                  >
                    {row.title}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 truncate text-xs",
                      row.stage === 13 ? "text-warning" : "text-label-tertiary",
                    )}
                  >
                    {row.reason}
                  </span>
                </span>
                <span
                  className={cn(
                    "w-35 shrink-0 text-xs",
                    row.queueable ? "text-label-secondary" : "text-label-tertiary",
                  )}
                >
                  {row.project}
                </span>
                <span className="w-33 shrink-0">
                  <StagePill stage={row.stage} label={null} />
                </span>
              </div>
            ))}
          </ListBox>
        ) : null}
        <Muted>
          {gt`Started tickets run units one at a time, each on its own branch. Nothing is written to Invoyer until you click.`}
        </Muted>
      </div>
      <div className="flex flex-col gap-2">
        <SectionHeading
          title={gt`This morning`}
          note={gt`Started from the queue since yesterday`}
        />
        {runs.status === "ready" && runs.data.length === 0 ? (
          <Muted>{gt`Nothing started from the queue.`}</Muted>
        ) : null}
        {runs.status === "ready" && runs.data.length > 0 ? (
          <ListBox>
            {runs.data.map((run) => (
              <div key={`${run.date}:${run.code}`} className={ROW}>
                <span className="w-26 shrink-0 font-mono text-xs font-medium text-accent-text">
                  {run.code}
                </span>
                <span className="grow truncate text-harness-nav text-label-primary">
                  {run.title}
                </span>
                <span className="w-30 shrink-0 font-mono text-2xs text-label-tertiary">
                  {run.date}
                </span>
                <PillButton onClick={() => source.openSession(run.threadId)}>
                  {gt({ context: "verb, opens a session" })`Open`}
                </PillButton>
              </div>
            ))}
          </ListBox>
        ) : null}
      </div>
    </HarnessPage>
  );
}
