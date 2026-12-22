import type { HarnessRunCommand } from "@t3tools/contracts/harnessTools";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import {
  Dot,
  ErrorLine,
  HarnessPage,
  HEAD_ROW,
  ListBox,
  Muted,
  PageHeading,
  Pill,
  PillButton,
  SectionHeading,
} from "./HarnessPage";
import { useHarnessRead, useHarnessSource } from "./harnessSource";

type GT = ReturnType<typeof useGT>;

function runStatusText(
  command: HarnessRunCommand,
  timestampFormat: TimestampFormat,
  gt: GT,
): string {
  switch (command.status) {
    case "running":
      return command.startedAt === null
        ? gt`running`
        : gt`running since ${{ time: formatShortTimestamp(command.startedAt, timestampFormat) }}`;
    case "failed":
      return command.exitCode !== null
        ? gt`ended with code ${{ code: command.exitCode }}`
        : (command.error ?? gt`could not start`);
    case "stopped":
      return command.startedAt === null ? gt`not started` : gt`stopped`;
  }
}

/** T4: dev servers, the shared heavy-test lock and local mail. Start and Stop are clicks. */
export function RunPreviewScreen() {
  const gt = useGT();
  const source = useHarnessSource();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [runs, reload] = useHarnessRead("runCommands", (read) => read.runCommands());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<{ id: string; lines: ReadonlyArray<string> } | null>(null);
  const commands = runs.status === "ready" ? runs.data.commands : [];
  const environment = runs.status === "ready" ? runs.data.environment : null;
  const running = commands.filter((command) => command.status === "running").length;

  const act = (id: string, run: () => Promise<void>) => {
    setBusy(id);
    setError(null);
    run().then(
      () => {
        setBusy(null);
        reload();
      },
      (failure: Error) => {
        setBusy(null);
        setError(failure.message);
        reload();
      },
    );
  };
  const toggleLog = (id: string) => {
    if (log?.id === id) {
      setLog(null);
      return;
    }
    source.runLog(id).then(
      (lines) => setLog({ id, lines }),
      (failure: Error) => setError(failure.message),
    );
  };

  return (
    <HarnessPage
      title={gt`Run & preview`}
      subtitle={
        environment
          ? environment.lockHeld
            ? gt`${{ running }} running · test lock held`
            : gt`${{ running }} running · test lock free`
          : undefined
      }
    >
      <PageHeading
        title={gt`Run & preview`}
        description={gt`Dev servers, the shared heavy-test lock and local mail. Commands stop when the app quits.`}
      />
      {runs.status === "failed" ? <ErrorLine>{runs.error.message}</ErrorLine> : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <div className="flex flex-col gap-2">
        <SectionHeading title={gt`Commands`} />
        {runs.status === "ready" && commands.length === 0 ? (
          <Muted>{gt`No commands yet. Add scripts to a project's t3.json or package.json.`}</Muted>
        ) : null}
        {commands.length > 0 ? (
          <ListBox>
            <div className={HEAD_ROW}>
              <span className="w-1.5 shrink-0" />
              <span className="w-26 shrink-0">{gt`Project`}</span>
              <span className="w-30 shrink-0">{gt`Name`}</span>
              <span className="grow">{gt`Command`}</span>
              <span className="w-37.5 shrink-0">{gt`Address`}</span>
              <span className="w-34 shrink-0">{gt`Status`}</span>
              <span className="w-26 shrink-0" />
            </div>
            {commands.map((command) => (
              <div
                key={command.id}
                className="flex flex-col border-b border-border last:border-b-0"
              >
                <div className="flex h-9 shrink-0 items-center gap-3">
                  <Dot
                    tone={
                      command.status === "running"
                        ? "success"
                        : command.status === "failed"
                          ? "destructive"
                          : "muted"
                    }
                  />
                  <span className="w-26 shrink-0 truncate text-harness-nav text-label-primary">
                    {command.project}
                  </span>
                  <span className="flex w-30 shrink-0 items-center gap-1.5 text-harness-nav text-label-primary">
                    <span className="truncate">{command.name}</span>
                    {command.heavy ? (
                      <Pill tone="warning">{gt({ context: "heavy test run" })`heavy`}</Pill>
                    ) : null}
                  </span>
                  <span className="min-w-0 grow truncate font-mono text-xs text-label-secondary">
                    {command.command}
                  </span>
                  <span
                    className={cn(
                      "w-37.5 shrink-0 truncate font-mono text-xs",
                      command.address ? "text-accent-text" : "text-label-tertiary",
                    )}
                  >
                    {command.address}
                  </span>
                  <span
                    className={cn(
                      "w-34 shrink-0 truncate text-xs",
                      command.status === "failed" ? "text-destructive" : "text-label-secondary",
                    )}
                  >
                    {runStatusText(command, timestampFormat, gt)}
                  </span>
                  <span className="flex w-26 shrink-0 justify-end gap-1.5">
                    {command.status === "running" ? (
                      <PillButton
                        tone="destructive"
                        disabled={busy === command.id}
                        onClick={() => act(command.id, () => source.stopRun(command.id))}
                      >
                        {gt({ context: "stops a dev server" })`Stop`}
                      </PillButton>
                    ) : (
                      <PillButton
                        tone="outline"
                        disabled={busy === command.id}
                        onClick={() => act(command.id, () => source.startRun(command.id))}
                      >
                        {gt({ context: "starts a dev server" })`Start`}
                      </PillButton>
                    )}
                    {command.startedAt !== null ? (
                      <PillButton
                        aria-expanded={log?.id === command.id}
                        onClick={() => toggleLog(command.id)}
                      >
                        {gt({ context: "command output" })`Log`}
                      </PillButton>
                    ) : null}
                  </span>
                </div>
                {log?.id === command.id ? (
                  <pre className="max-h-60 overflow-auto bg-muted px-3 py-2 font-mono text-2xs leading-3.5 whitespace-pre-wrap text-label-secondary">
                    {log.lines.length === 0 ? gt`No output yet.` : log.lines.join("\n")}
                  </pre>
                ) : null}
              </div>
            ))}
          </ListBox>
        ) : null}
      </div>
      {environment ? (
        <div className="flex gap-2.5">
          <div className="flex grow basis-0 flex-col gap-1 rounded-harness-card bg-muted p-3">
            <p className="text-2xs leading-3.5 font-medium text-label-secondary">{gt`Test run lock`}</p>
            <p className="flex items-center gap-2 text-harness-title font-semibold text-label-primary">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 rounded-sm",
                  environment.lockHeld ? "bg-warning" : "bg-success",
                )}
              />
              {environment.lockHeld ? gt`Held right now` : gt`Free`}
            </p>
            <p className="font-mono text-2xs leading-3.5 text-label-secondary">
              {environment.lockFile}
            </p>
            <p className="text-xs text-label-secondary">
              {environment.lockHeld
                ? gt`Heavy runs started here wait their turn.`
                : gt`Heavy runs start right away.`}
            </p>
          </div>
          <div className="flex grow basis-0 flex-col gap-1 rounded-harness-card bg-muted p-3">
            <p className="text-2xs leading-3.5 font-medium text-label-secondary">{gt`Local mail · Mailpit`}</p>
            <p className="text-harness-title font-semibold text-label-primary">
              {environment.mailCount === null
                ? gt`Mailpit is not reachable`
                : gt`${{ count: environment.mailCount }} caught messages`}
            </p>
            <p className="font-mono text-2xs leading-3.5 text-accent-text">{environment.mailUrl}</p>
            <p className="text-xs text-label-secondary">{gt`Nothing sent locally reaches a real inbox.`}</p>
          </div>
        </div>
      ) : null}
    </HarnessPage>
  );
}
