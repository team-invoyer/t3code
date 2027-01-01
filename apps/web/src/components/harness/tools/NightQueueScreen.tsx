import { useAtomValue } from "@effect/atom-react";
import type { TicketHome } from "@t3tools/client-runtime/harness/computers";
import { isVerifiedLive } from "@t3tools/client-runtime/harness/ticket-groups";
import type { HarnessQueueStarted } from "@t3tools/contracts/harnessTools";
import * as Atom from "effect/reactivity/Atom";
import { part, plural, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { useSeveralComputers } from "../computers";
import { useMayHaveItText } from "../tickets/StartOnComputer";
import { OpenTicketButton } from "../tickets/TicketSessionButton";
import {
  ErrorLine,
  HarnessPage,
  HEAD_ROW,
  ListBox,
  Muted,
  PillButton,
  ROW,
  SectionHeading,
  StagePill,
} from "./HarnessPage";
import { todayIsoDate, useHarnessRead, useHarnessSource } from "./harnessSource";

const NO_HOME: TicketHome = { kind: "none" };
const NO_HOMES = Atom.make((): ReadonlyMap<string, TicketHome | null> => new Map());

function yesterday(date: string): string {
  const day = new Date(`${date}T12:00:00`);
  day.setDate(day.getDate() - 1);
  return todayIsoDate(day);
}

/** The stage says by itself why one further on, or a blocked one, is not coded tonight. */
const LAST_CODING_STAGE = 6;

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
  const several = useSeveralComputers() && all.length > 0;
  const homes = useAtomValue(
    several ? source.ticketHomesAtom(all.map(({ code }) => code).join(" ")) : NO_HOMES,
  );
  const mayHaveItText = useMayHaveItText();
  // A ticket runs on one computer: one that is open anywhere, or may be, never starts unasked.
  const homeOf = (code: string) => (several ? (homes.get(code) ?? null) : NO_HOME);
  const ready = all.filter(({ queueable, code }) => {
    const home = homeOf(code);
    return queueable && home !== null && home.kind !== "on";
  });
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
    <HarnessPage title={gt`Night queue`}>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 grow text-lg leading-6 font-semibold text-label-primary">
          {all.length === 0
            ? null
            : ready.length === 0
              ? gt`Nothing ready`
              : gt`${{ ready: ready.length }} of ${{ count: all.length }} ready`}
        </h2>
        <PillButton tall onClick={refresh}>
          {gt`Refresh`}
        </PillButton>
        <PillButton tone="primary" tall disabled={busy || chosen.length === 0} onClick={start}>
          <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3" fill="currentColor">
            <path d="M3.5 2V10L10 6L3.5 2Z" />
          </svg>
          {chosen.length === 0
            ? gt({ context: "verb, starts a session" })`Start`
            : gt`${plural({ count: chosen.length }, { one: part`Start ${{ count: chosen.length }} ticket`, other: part`Start ${{ count: chosen.length }} tickets` })}`}
        </PillButton>
      </div>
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
        {rows.status === "failed" ? <ErrorLine>{rows.error.message}</ErrorLine> : null}
        {rows.status === "ready" && all.length === 0 ? <Muted>{gt`Nothing planned`}</Muted> : null}
        {all.length > 0 ? (
          <ListBox>
            <div className={HEAD_ROW}>
              <span className="w-4 shrink-0" />
              <span className="w-26 shrink-0">{gt`Ticket`}</span>
              <span className="grow">{gt`Title`}</span>
              <span className="w-35 shrink-0 max-xl:hidden">{gt`Project`}</span>
              <span className="w-33 shrink-0">{gt`Stage`}</span>
            </div>
            {all.map((row) => {
              const home = homeOf(row.code);
              const queueable = ready.includes(row);
              return (
                <div key={row.code} className={cn(ROW, "max-xl:h-12")}>
                  {queueable ? (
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
                      queueable ? "text-accent-text" : "text-label-secondary",
                    )}
                  >
                    {row.code}
                  </span>
                  <span className="flex min-w-0 grow items-baseline gap-x-2 overflow-hidden max-xl:flex-col">
                    <span
                      className={cn(
                        "max-w-full min-w-0 truncate text-harness-nav",
                        queueable ? "text-label-primary" : "text-label-secondary",
                      )}
                    >
                      {row.title}
                    </span>
                    {home?.kind === "on" ||
                    row.queueable ||
                    row.stage > LAST_CODING_STAGE ? null : (
                      <span className="max-w-full min-w-0 truncate text-xs text-label-tertiary">
                        {row.reason}
                      </span>
                    )}
                    {queueable && home?.kind === "unsure"
                      ? home.notConnected.map((computer) => (
                          <span
                            key={computer.environmentId}
                            className="max-w-full min-w-0 truncate text-xs text-warning"
                          >
                            {mayHaveItText(computer)}
                          </span>
                        ))
                      : null}
                  </span>
                  {several && home?.kind === "on" ? (
                    <OpenTicketButton
                      code={row.code}
                      home={home}
                      tone="outline"
                      finished={isVerifiedLive(row)}
                    />
                  ) : null}
                  <span className="flex shrink-0 gap-x-3 max-xl:w-33 max-xl:flex-col-reverse xl:items-center">
                    <span
                      className={cn(
                        "truncate text-xs xl:w-35",
                        queueable ? "text-label-secondary" : "text-label-tertiary",
                      )}
                    >
                      {row.project}
                    </span>
                    <span className="w-33 shrink-0">
                      <StagePill stage={row.stage} label={null} />
                    </span>
                  </span>
                </div>
              );
            })}
          </ListBox>
        ) : null}
      </div>
      {runs.status === "ready" && runs.data.length > 0 ? (
        <div className="flex flex-col gap-2">
          <SectionHeading title={gt`This morning`} />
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
        </div>
      ) : null}
    </HarnessPage>
  );
}
