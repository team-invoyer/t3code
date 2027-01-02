import { codeInTitle, titleWithoutCode } from "@t3tools/client-runtime/harness/ticket-code";
import {
  isBandInHeading,
  testBands,
  type TestGroup,
  type TestRowCard,
  type TestTone,
  testsHeading,
} from "@t3tools/client-runtime/harness/test-card";
import type { AllTests, TestAt } from "@t3tools/client-runtime/harness/tests";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { HarnessPillButton } from "../session/HarnessPillButton";
import type { TestingRun } from "../session/testingRun";
import { CheckBar, DOT, TONE_TEXT } from "./CheckBar";
import type { RunState } from "./stepRuns";

/** A run of the earlier kind, which asked the owner step by step. */
export interface StepRunAt {
  readonly environmentId: EnvironmentId;
  readonly run: TestingRun;
  readonly state: RunState;
}

const RUN_TONE: Record<RunState["kind"], TestTone> = {
  waiting: "now",
  feedback: "warning",
  unfinished: "plain",
  unconfirmed: "plain",
  confirmed: "good",
  declined: "warning",
};

function useRunStateLabel(): (state: RunState) => string {
  const gt = useGT();
  return (state) => {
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
}

function Band({
  title,
  note,
  tone,
  isNamed = false,
  children,
}: {
  readonly title: string;
  readonly note: string | null;
  readonly tone: TestTone;
  /** The page's heading says it. */
  readonly isNamed?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="group/band flex flex-col">
      {isNamed ? null : (
        <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border bg-muted px-3 text-xs">
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT[tone])} />
          <h3 className="font-semibold text-label-primary">{title}</h3>
          {note === null ? null : <p className="min-w-0 truncate text-label-secondary">{note}</p>}
        </div>
      )}
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/** Paper T1's row: what is wide stands in line; where it is narrow the state goes under the title. */
function Row({
  code,
  title,
  reason = null,
  faded = false,
  done,
  detail,
  computer,
  state,
  at,
  verb,
  onOpen,
}: {
  readonly code: string | null;
  readonly title: string;
  readonly reason?: TestRowCard["reason"];
  readonly faded?: boolean;
  readonly done: boolean;
  readonly detail: ReactNode;
  readonly computer: string | undefined;
  readonly state: TestRowCard["state"];
  readonly at: string;
  readonly verb: Pick<NonNullable<TestRowCard["verb"]>, "kind" | "label"> | null;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const name = verb === null ? "" : gt`${{ action: verb.label }} ${{ ticket: code ?? title }}`;
  return (
    <li
      className={cn(
        "flex shrink-0 items-center gap-2.5 border-b border-border px-3 text-xs group-last/band:last:border-b-0",
        done ? "min-h-9" : "min-h-11",
        faded && "opacity-50",
      )}
      data-harness-test-row={code ?? ""}
    >
      <p
        className={cn(
          "w-20 shrink-0 truncate @max-[36rem]/tests:w-14",
          code === null ? "text-label-tertiary" : "font-mono text-accent-text",
          !done && "font-medium",
        )}
      >
        {code ?? gt`No ticket`}
      </p>
      <div className="flex min-w-0 grow items-center gap-2.5 @max-[56rem]/tests:flex-col @max-[56rem]/tests:items-start @max-[56rem]/tests:gap-1 @max-[56rem]/tests:py-2">
        <div className="flex min-w-0 max-w-full grow flex-col">
          <p
            className={cn(
              "truncate text-harness-nav",
              state.tone === "bad" ? "text-destructive" : "text-label-primary",
              !done && "font-medium",
            )}
          >
            {title}
            {computer === undefined ? null : (
              <span className="ps-2 text-2xs font-normal text-label-tertiary">{computer}</span>
            )}
          </p>
          {reason === null ? null : (
            <Tooltip>
              <TooltipTrigger
                render={<p className={cn("line-clamp-2 pb-1.5", TONE_TEXT[reason.tone])} />}
              >
                {reason.text}
              </TooltipTrigger>
              <TooltipPopup className="max-w-100 whitespace-normal">{reason.text}</TooltipPopup>
            </Tooltip>
          )}
        </div>
        <div className="flex shrink-0 items-center @max-[56rem]/tests:max-w-full @max-[56rem]/tests:shrink @max-[56rem]/tests:flex-wrap @max-[56rem]/tests:gap-x-2.5">
          <div className="w-37.5 max-w-full shrink-0 text-label-secondary">{detail}</div>
          <p
            className={cn(
              "w-45 max-w-full shrink-0 truncate ps-2.5 font-medium @max-[56rem]/tests:w-auto @max-[56rem]/tests:ps-0 @max-[36rem]/tests:whitespace-normal",
              TONE_TEXT[state.tone],
            )}
          >
            {state.text}
          </p>
        </div>
      </div>
      <p className="w-12 shrink-0 text-right text-label-secondary">{at}</p>
      <div className="flex w-30 shrink-0 justify-end @max-[36rem]/tests:w-auto">
        {verb === null ? null : verb.kind === "plain" ? (
          <button
            type="button"
            aria-label={name}
            className="cursor-pointer rounded-md px-2.5 py-1 font-medium text-accent-text outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={onOpen}
          >
            {verb.label}
          </button>
        ) : (
          <HarnessPillButton
            tone={verb.kind === "main" ? "primary" : "outline"}
            className="px-3"
            aria-label={name}
            onClick={onOpen}
          >
            {verb.label}
          </HarnessPillButton>
        )}
      </div>
    </li>
  );
}

type Filter = "all" | TestGroup | "steps";

/**
 * Paper T1: every ticket's test over all computers, by who has to do something. Runs of the earlier
 * kind stay readable under them.
 */
export function TestsView({
  all: { old, read, tests },
  known,
  nowMs,
  computerName,
  away,
  runs,
  runsCut,
  error,
  onOpen,
  onOpenRun,
}: {
  readonly all: AllTests;
  /** Every computer has said which tests it has. */
  readonly known: boolean;
  readonly nowMs: number;
  /** Undefined where there is only one computer to name. */
  readonly computerName: (environmentId: EnvironmentId) => string | undefined;
  /** The computers whose tests may be missing or old. */
  readonly away: ReadonlyArray<string>;
  readonly runs: ReadonlyArray<StepRunAt>;
  /** The server left out older runs. */
  readonly runsCut: boolean;
  readonly error: string | null;
  readonly onOpen: (at: TestAt, what: "test" | "chat") => void;
  readonly onOpenRun: (at: StepRunAt) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const runState = useRunStateLabel();
  const [picked, setPicked] = useState<Filter>("all");
  const bands = testBands(tests, nowMs, m);
  const heading = testsHeading(bands, known, m);
  const isNamed = runs.length === 0 && isBandInHeading(bands);
  const count = (group: TestGroup) => bands.find((band) => band.group === group)?.rows.length ?? 0;
  const shown = bands.reduce((sum, band) => sum + band.rows.length, runs.length);
  const groups: ReadonlyArray<{ readonly id: Filter; readonly label: string; readonly n: number }> =
    [
      {
        id: "halted" as const,
        label: gt`Stopped ${{ n: count("halted") }}`,
        n: count("halted"),
      },
      { id: "waits" as const, label: gt`Waits on you ${{ n: count("waits") }}`, n: count("waits") },
      {
        id: "tested" as const,
        label: gt`In progress ${{ n: count("tested") }}`,
        n: count("tested"),
      },
      {
        id: "parked" as const,
        label: gt`Not live yet ${{ n: count("parked") }}`,
        n: count("parked"),
      },
      { id: "done" as const, label: gt`Done ${{ n: count("done") }}`, n: count("done") },
      { id: "steps" as const, label: gt`Step by step ${{ n: runs.length }}`, n: runs.length },
    ].filter(({ n }) => n > 0);
  const filters = [{ id: "all" as const, label: gt`All` }, ...groups];
  // A band can empty while it is picked; then all show again.
  const filter = filters.some(({ id }) => id === picked) ? picked : "all";
  return (
    <div className="@container/tests flex grow flex-col gap-3.5">
      <div className="flex min-h-7.5 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2 empty:hidden">
        {shown === 0 ? null : (
          <h2 className="grow text-lg leading-6 font-semibold text-label-primary">{heading}</h2>
        )}
        {groups.length < 2 ? null : (
          <div
            role="group"
            aria-label={gt`Which tests to show`}
            className="flex gap-0.5 rounded-lg bg-secondary p-0.5"
          >
            {filters.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                className={cn(
                  "cursor-pointer rounded-md border px-2.5 py-0.75 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  filter === id
                    ? "border-border bg-card font-semibold text-label-primary"
                    : "border-transparent text-label-secondary",
                )}
                onClick={() => setPicked(id)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {away.length === 0 ? null : (
        <p className="text-xs text-warning">
          {gt`Not connected: ${{ computers: away.join(", ") }}`}
        </p>
      )}
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {shown === 0 ? (
        <p className="m-auto text-xs text-label-secondary">
          {read.size === 0 && away.length === 0 ? gt`Reading the tests…` : gt`No tests yet`}
        </p>
      ) : (
        <div className="flex shrink-0 flex-col overflow-clip rounded-harness-card border border-border">
          {bands
            .filter(({ group }) => filter === "all" || filter === group)
            .map(({ group, note, rows, title, tone }) => (
              <Band key={group} title={title} note={note} tone={tone} isNamed={isNamed}>
                {rows.map(({ at, card }) => (
                  <Row
                    key={`${at.environmentId} ${at.test.ticket}`}
                    code={at.test.ticket}
                    title={card.title ?? card.newer ?? ""}
                    reason={card.reason}
                    faded={old.has(at.environmentId)}
                    done={group === "done" || group === "parked"}
                    detail={
                      group === "done" || group === "parked" ? (
                        card.tally
                      ) : (
                        <CheckBar bar={card.bar} className="gap-0.75" />
                      )
                    }
                    computer={computerName(at.environmentId)}
                    // The band's title has it already.
                    state={
                      card.state.text === title && !isNamed
                        ? { ...card.state, text: "" }
                        : card.state
                    }
                    at={formatCompactRelativeTime(at.test.updatedAt, m, nowMs)}
                    verb={card.verb}
                    onOpen={() => onOpen(at, card.verb?.opens ?? "test")}
                  />
                ))}
              </Band>
            ))}
          {runs.length > 0 && (filter === "all" || filter === "steps") ? (
            <Band title={gt`Step by step`} note={null} tone="plain">
              {runs.map((at) => {
                const { run, state } = at;
                const code = run.ticketCode ?? codeInTitle(run.threadTitle);
                const passed = run.steps.filter((step) => step.state === "pass").length;
                return (
                  <Row
                    key={`${at.environmentId} ${run.threadId} ${run.id}`}
                    code={code}
                    title={titleWithoutCode(run.threadTitle, code)}
                    done
                    detail={gt`${{ passed }} of ${{ total: run.steps.length }}`}
                    computer={computerName(at.environmentId)}
                    state={{ text: runState(state), tone: RUN_TONE[state.kind] }}
                    at={formatCompactRelativeTime(new Date(run.askedAt).toISOString(), m, nowMs)}
                    verb={{
                      label: gt`Open session`,
                      kind: state.kind === "waiting" ? "main" : "plain",
                    }}
                    onOpen={() => onOpenRun(at)}
                  />
                );
              })}
            </Band>
          ) : null}
        </div>
      )}
      {runsCut ? (
        <p className="text-xs text-label-secondary">
          <T>Older runs aren't listed.</T>
        </p>
      ) : null}
    </div>
  );
}
