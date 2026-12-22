import { harnessTaskCode, type HarnessScheduledRow } from "@t3tools/contracts/harnessTools";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import {
  ErrorLine,
  HarnessPage,
  HEAD_ROW,
  ListBox,
  Muted,
  PageHeading,
  Pill,
  PillButton,
} from "./HarnessPage";
import { useHarnessRead, useHarnessSource } from "./harnessSource";

/** T5: a task runs only when the owner sealed its exact text; any edit switches it off. */
export function ScheduledScreen() {
  const gt = useGT();
  const [rows, reload] = useHarnessRead("scheduled", (read) => read.scheduled());
  const [open, setOpen] = useState<string | null>(null);
  const all = rows.status === "ready" ? rows.data : [];
  const waiting = all.filter((row) => row.state !== "on" && row.state !== "off").length;

  return (
    <HarnessPage
      title={gt`Scheduled`}
      subtitle={gt`${{ count: all.length }} tasks · ${{ waiting }} wait for your approval`}
    >
      <PageHeading
        title={gt`Scheduled`}
        description={gt`A prompt on a schedule, run as a session in its project's folder. Tasks an agent adds stay off until you switch them on.`}
        actions={
          <Link
            to="/settings/scheduled-tasks"
            className="inline-flex h-6.5 items-center gap-1.5 rounded-full bg-secondary px-3 text-xs font-medium text-label-primary"
          >
            {gt`Add a scheduled task`}
          </Link>
        }
      />
      {rows.status === "failed" ? <ErrorLine>{rows.error.message}</ErrorLine> : null}
      {rows.status === "ready" && all.length === 0 ? (
        <Muted>{gt`No scheduled tasks.`}</Muted>
      ) : null}
      {all.length > 0 ? (
        <ListBox>
          <div className={HEAD_ROW}>
            <span className="w-7 shrink-0">{gt({ context: "switched on" })`On`}</span>
            <span className="w-42 shrink-0">{gt`Name`}</span>
            <span className="grow">{gt`Task · prompt`}</span>
            <span className="w-50 shrink-0 text-right">{gt`Next run`}</span>
            <span className="w-19 shrink-0" />
          </div>
          {all.map((row) => (
            <ScheduledTaskRow
              key={row.taskId}
              row={row}
              open={open === row.taskId}
              onToggleOpen={() =>
                setOpen((current) => (current === row.taskId ? null : row.taskId))
              }
              onChanged={reload}
            />
          ))}
        </ListBox>
      ) : null}
    </HarnessPage>
  );
}

function ScheduledTaskRow(props: {
  readonly row: HarnessScheduledRow;
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const source = useHarnessSource();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { row } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const on = row.state === "on";

  const act = (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    run().then(
      () => {
        setBusy(false);
        props.onChanged();
      },
      (failure: Error) => {
        setBusy(false);
        setError(failure.message);
      },
    );
  };

  const approve = () => {
    if (row.code !== null && row.seen !== null) {
      const { code, seen } = row;
      act(() => source.scheduledApprove({ taskId: row.taskId, code, seen }));
      return;
    }
    const code = harnessTaskCode(codeInput);
    if (code === null) {
      setError(gt`That is not a task code, such as KAS-042.`);
      return;
    }
    act(async () => {
      const seen = await source.scheduledView(row.taskId, code);
      await source.scheduledApprove({ taskId: row.taskId, code, seen });
    });
  };

  const status =
    row.state === "on" ? (
      <span className="text-2xs text-label-secondary" data-scheduled-next-run="">
        {row.nextRunAt ? formatDateTimeTimestamp(row.nextRunAt, timestampFormat) : null}
      </span>
    ) : row.state === "switchedOff" ? (
      <Pill tone="warning">{gt`Switched off: text changed`}</Pill>
    ) : row.state === "waiting" ? (
      <Pill tone="warning">{gt`Waits for your approval`}</Pill>
    ) : row.state === "needsCode" ? (
      <span className="text-2xs text-label-tertiary">{gt`switched off`}</span>
    ) : (
      <span className="text-2xs text-label-tertiary">{gt`switched off`}</span>
    );

  return (
    <div
      className="flex flex-col border-b border-border last:border-b-0"
      data-scheduled-state={row.state}
    >
      <div className="flex h-9 shrink-0 items-center gap-3">
        <span className="flex w-7 shrink-0">
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={gt`Switch ${{ title: row.title }} off`}
            disabled={!on || busy}
            className={cn(
              "flex h-4 w-7 items-center rounded-full p-0.5",
              on ? "cursor-pointer justify-end bg-primary" : "bg-input",
            )}
            onClick={() => act(() => source.scheduledRevoke(row.taskId))}
          >
            <span className="size-3 rounded-full bg-card" />
          </button>
        </span>
        <span
          className={cn(
            "w-42 shrink-0 truncate text-harness-nav",
            row.state === "needsCode" ? "text-label-secondary" : "text-label-primary",
          )}
        >
          {row.title}
        </span>
        <span className="min-w-0 grow truncate text-xs text-label-secondary">
          {row.code === null ? (
            <span className="font-medium text-warning">{gt`Add a task code: every run belongs to one`}</span>
          ) : (
            <>
              <span className="font-mono text-accent-text">{row.code}</span> · {row.prompt}
            </>
          )}
        </span>
        <span className="flex w-50 shrink-0 justify-end">
          {row.lastRunError ? (
            <span className="truncate text-2xs text-destructive">{row.lastRunError}</span>
          ) : (
            status
          )}
        </span>
        <span className="flex w-19 shrink-0 justify-end">
          <button
            type="button"
            className="cursor-pointer text-2xs text-label-secondary"
            aria-expanded={props.open}
            onClick={props.onToggleOpen}
          >
            {props.open ? gt`Hide` : gt`Show all`}
          </button>
        </span>
      </div>
      {props.open ? (
        <div className="flex gap-4 pb-3 pl-10">
          <div className="flex min-w-0 grow flex-col gap-1">
            <p className="text-2xs leading-3.5 text-label-tertiary">{gt`Prompt, in full`}</p>
            <p className="rounded-lg bg-muted px-2.5 py-2 text-harness-nav leading-4.5 whitespace-pre-wrap text-label-primary">
              {row.prompt}
            </p>
            {row.note ? <p className="text-xs text-warning">{row.note}</p> : null}
            {on ? null : (
              <p className="text-xs text-warning">
                {gt`Read all of it before you switch the task on: it runs as a session without asking.`}
              </p>
            )}
          </div>
          {on ? null : (
            <div className="flex w-75 shrink-0 flex-col gap-2">
              {row.code === null ? (
                <div className="flex flex-col gap-0.5">
                  <label
                    htmlFor={`code-${row.taskId}`}
                    className="text-2xs leading-3.5 text-label-tertiary"
                  >
                    {gt`Task code`}
                  </label>
                  <input
                    id={`code-${row.taskId}`}
                    className="h-7 rounded-lg border border-input px-2 font-mono text-xs outline-none focus:border-primary"
                    value={codeInput}
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- An example task code.
                    placeholder="KAS-042"
                    onChange={(event) => setCodeInput(event.target.value)}
                  />
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  <p className="text-2xs leading-3.5 text-label-tertiary">{gt`Task`}</p>
                  <p className="font-mono text-xs text-accent-text">{row.code}</p>
                </div>
              )}
              <PillButton tone="primary" disabled={busy} onClick={approve}>
                {gt`Approve and switch on`}
              </PillButton>
              <p className="text-2xs leading-3.5 text-label-tertiary">
                {gt`Your approval is sealed to this exact text. Any later change switches the task off again.`}
              </p>
              {error ? <ErrorLine>{error}</ErrorLine> : null}
            </div>
          )}
          {on && error ? <ErrorLine>{error}</ErrorLine> : null}
        </div>
      ) : null}
    </div>
  );
}
