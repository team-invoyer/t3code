import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import type { HarnessQuestionsList } from "@t3tools/contracts/harnessQuestions";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { LEADING_SEPARATOR, testingRuns, type TestingRun } from "../session/testingRun";
import { runRows, type RunState } from "./smokeRunsModel";

const STATE_TEXT: Record<RunState["kind"], string> = {
  waiting: "text-accent-text",
  feedback: "text-warning",
  unfinished: "text-label-secondary",
  unconfirmed: "text-label-secondary",
  confirmed: "text-success",
  declined: "text-warning",
};

/** A session's title starts with its ticket code, which the row already shows. */
const sessionName = ({ ticketCode, threadTitle }: TestingRun) =>
  ticketCode !== null && threadTitle.startsWith(ticketCode)
    ? threadTitle.slice(ticketCode.length).replace(LEADING_SEPARATOR, "")
    : threadTitle;

export function SmokeRunsView({
  environmentId,
  list,
  error,
}: {
  readonly environmentId: EnvironmentId;
  /** Null until the first answer from the server. */
  readonly list: HarnessQuestionsList | null;
  readonly error: string | null;
}) {
  return (
    <>
      {error === null ? null : (
        <p className="mb-3 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {list !== null ? (
        <SmokeRunsTable environmentId={environmentId} list={list} />
      ) : error === null ? (
        <p className="m-auto text-xs text-label-secondary">
          <T>Loading the testing runs…</T>
        </p>
      ) : null}
    </>
  );
}

function SmokeRunsTable({
  environmentId,
  list,
}: {
  readonly environmentId: EnvironmentId;
  readonly list: HarnessQuestionsList;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const navigate = useNavigate();
  const rows = runRows(testingRuns(list.rows, list.truncated));
  const older = list.truncated ? (
    <p className="mt-3 text-xs text-label-secondary">
      <T>Older runs aren't listed.</T>
    </p>
  ) : null;
  const stateLabel = (state: RunState) => {
    switch (state.kind) {
      case "waiting":
        return state.on === "sign-off"
          ? gt`Waits for your sign-off`
          : state.on === "production"
            ? gt`Production waits on you`
            : gt`Step ${{ step: state.on }} waits on you`;
      case "feedback":
        return gt`Feedback`;
      case "unfinished":
        return gt`Not finished`;
      case "unconfirmed":
        return gt`Not confirmed yet`;
      case "confirmed":
        return state.production ? gt`You confirmed production` : gt`You confirmed`;
      case "declined":
        return state.production ? gt`You did not confirm production` : gt`You did not confirm`;
    }
  };
  if (rows.length === 0) {
    return (
      <div className="m-auto text-center text-xs text-label-secondary">
        {list.truncated ? null : <T>No session has run a test with you yet.</T>}
        {older}
      </div>
    );
  }
  return (
    <>
      <div
        className="flex flex-col rounded-harness-card border border-border px-3"
        role="table"
        aria-label={gt`Testing runs`}
      >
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
          <p role="columnheader" className="w-37.5 shrink-0">
            <T>Steps passed</T>
          </p>
          <p role="columnheader" className="w-45 shrink-0">
            <T>State</T>
          </p>
          <p role="columnheader" className="w-27.5 shrink-0">
            <T>Tree</T>
          </p>
          <p role="columnheader" className="w-35 shrink-0">
            <T>Last asked</T>
          </p>
          <p role="columnheader" className="w-27.5 shrink-0" aria-label={gt`Session`} />
        </div>
        {rows.map(({ run, state }) => {
          const passed = run.steps.filter((step) => step.state === "pass").length;
          const total = run.steps.length;
          return (
            <div
              key={`${run.threadId} ${run.id}`}
              role="row"
              className="flex h-9 shrink-0 items-center gap-3 border-b border-border last:border-b-0"
              data-harness-smoke-run={run.id}
            >
              <p role="cell" className="w-22.5 shrink-0 font-mono text-2xs text-label-secondary">
                {run.id}
              </p>
              <div
                role="cell"
                className="flex min-w-0 grow items-baseline gap-2"
                data-run-session=""
              >
                <p
                  className={cn(
                    "shrink-0 text-xs font-medium",
                    run.ticketCode === null ? "text-label-tertiary" : "font-mono text-accent-text",
                  )}
                >
                  {run.ticketCode ?? gt`No ticket`}
                </p>
                <p className="min-w-0 truncate text-2xs text-label-tertiary">{sessionName(run)}</p>
              </div>
              <div role="cell" className="flex w-37.5 shrink-0 items-center gap-2">
                <div className="flex h-1 w-20 shrink-0 rounded-xs bg-secondary">
                  <div
                    className={cn(
                      "h-1 rounded-xs",
                      state.kind === "feedback" ? "bg-warning" : "bg-success",
                    )}
                    style={{ width: `${(passed / total) * 100}%` }}
                  />
                </div>
                <p className="text-2xs text-label-secondary" data-run-answers="">
                  {gt`${{ passed }} of ${{ total }}`}
                </p>
              </div>
              <p
                role="cell"
                className={cn("w-45 shrink-0 truncate text-xs font-medium", STATE_TEXT[state.kind])}
                data-run-state={state.kind}
              >
                {stateLabel(state)}
              </p>
              <p
                role="cell"
                className="w-27.5 shrink-0 truncate font-mono text-2xs text-label-secondary"
              >
                {run.signOff?.tree.slice(0, 12)}
              </p>
              <p
                role="cell"
                className="w-35 shrink-0 text-2xs text-label-secondary"
                data-run-time=""
              >
                {formatDateTimeTimestamp(new Date(run.askedAt).toISOString(), timestampFormat)}
              </p>
              <div role="cell" className="flex w-27.5 shrink-0 justify-end">
                <Button
                  size="xs"
                  variant={state.kind === "waiting" ? "default" : "outline"}
                  onClick={() =>
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(scopeThreadRef(environmentId, run.threadId)),
                      search: { sessionTab: "smoke" },
                    })
                  }
                >
                  <T>Open session</T>
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      {older}
    </>
  );
}
