import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import {
  Dot,
  ErrorLine,
  HarnessPage,
  HEAD_ROW,
  ListBox,
  Muted,
  PageHeading,
  Pill,
  SectionHeading,
} from "./HarnessPage";
import { useHarnessRead } from "./harnessSource";

// shortcut: read-only until the server ports Harness runs.rs (U6b P3, U14 P4); Start, Stop and
// Log need that service, so they are not offered yet.

/** T4: dev servers, the shared heavy-test lock and local mail. */
export function RunPreviewScreen() {
  const gt = useGT();
  const [runs] = useHarnessRead("runCommands", (read) => read.runCommands());
  const commands = runs.status === "ready" ? runs.data.commands : [];
  const environment = runs.status === "ready" ? runs.data.environment : null;
  const running = commands.filter((command) => command.status === "running").length;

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
      <div className="flex flex-col gap-2">
        <SectionHeading title={gt`Commands`} />
        {runs.status === "ready" && commands.length === 0 ? (
          <Muted>{gt`No commands yet.`}</Muted>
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
            </div>
            {commands.map((command) => (
              <div
                key={command.id}
                className="flex h-9 shrink-0 items-center gap-3 border-b border-border last:border-b-0"
              >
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
                  {command.name}
                  {command.heavy ? (
                    <Pill tone="warning">{gt({ context: "heavy test run" })`heavy`}</Pill>
                  ) : null}
                </span>
                <span className="min-w-0 grow truncate font-mono text-xs text-label-secondary">
                  {command.command}
                </span>
                <span
                  className={cn(
                    "w-37.5 shrink-0 font-mono text-xs",
                    command.address ? "text-accent-text" : "text-label-tertiary",
                  )}
                >
                  {command.address}
                </span>
                <span
                  className={cn(
                    "w-34 shrink-0 text-xs",
                    command.status === "failed" ? "text-destructive" : "text-label-secondary",
                  )}
                >
                  {command.statusText}
                </span>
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
            <p className="text-xs text-label-secondary">{environment.lockNote}</p>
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
