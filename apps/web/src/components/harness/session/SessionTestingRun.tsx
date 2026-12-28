import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessQuestionsList } from "@t3tools/contracts/harnessQuestions";
import { ChevronRightIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { useClientSettings } from "~/hooks/useSettings";
import type { TurnItemDetailSource } from "~/state/queries";
import { formatShortTimestamp } from "~/timestampFormat";

import { FloatingRunList } from "./FloatingRunList";
import { StepPicture } from "./StepPicture";
import { StepRow, useStepStateLabel } from "./StepRow";
import { testingRuns, type TestingRun } from "./testingRun";

/** The session's Testing tab, read-only: the owner answers each step in Chat or Interview. */
export function SessionTestingRuns({
  list,
  environmentId,
  source,
}: {
  readonly list: HarnessQuestionsList;
  /** Undefined shows the lists without pictures. */
  readonly environmentId: EnvironmentId | undefined;
  readonly source: TurnItemDetailSource | undefined;
}) {
  const runs = testingRuns(list.rows, list.truncated);
  if (runs.length === 0) {
    return (
      <p className="m-auto text-xs text-label-secondary">
        {list.truncated ? (
          <T>No complete testing run among this session's latest questions.</T>
        ) : (
          <T>No testing run for this session yet.</T>
        )}
      </p>
    );
  }
  if (environmentId !== undefined) {
    return (
      <RunsOverPicture
        runs={runs}
        truncated={list.truncated}
        environmentId={environmentId}
        source={source}
      />
    );
  }
  return (
    <div className="flex min-h-0 grow flex-col gap-6 overflow-y-auto px-6 py-5">
      {runs.map((run) => (
        <div
          key={run.id}
          className="flex shrink-0 flex-col gap-3"
          data-harness-testing-run={run.id}
        >
          <div className="flex w-full max-w-xl flex-col rounded-harness-card border border-border px-3">
            <div className="flex h-9 shrink-0 items-center border-b border-border">
              <RunHead run={run} />
            </div>
            <RunSteps run={run} />
          </div>
          <RunConfirmations run={run} />
        </div>
      ))}
      {list.truncated ? <OlderRunsMissing /> : null}
    </div>
  );
}

/** One step's picture in the whole tab, the runs floating over it. */
function RunsOverPicture({
  runs,
  truncated,
  environmentId,
  source,
}: {
  readonly runs: ReadonlyArray<TestingRun>;
  readonly truncated: boolean;
  readonly environmentId: EnvironmentId;
  readonly source: TurnItemDetailSource | undefined;
}) {
  const gt = useGT();
  const [clicked, setClicked] = useState<{
    readonly run: string;
    readonly n: number;
    readonly stepAskedAt: number;
  } | null>(null);
  const [olderOpen, setOlderOpen] = useState(false);
  const newest = runs[0]!;
  const older = runs.slice(1);
  // A click holds until the newest run asks a step: nobody judges one beside another one's picture.
  // A long chat's list drops its oldest questions, and with them maybe the clicked step.
  const held =
    clicked?.stepAskedAt === newest.stepAskedAt
      ? runs.find(({ id, steps }) => id === clicked.run && clicked.n <= steps.length)
      : undefined;
  const run = held ?? newest;
  const n = held === undefined || clicked === null ? newest.lastAsked : clicked.n;
  const step = run.steps[n - 1]!;
  const stateLabel = useStepStateLabel(step.state);
  const position = gt`Step ${{ n }} of ${{ total: run.steps.length }}`;
  const steps = (listed: TestingRun) => (
    <RunSteps
      run={listed}
      shown={listed === run ? n : null}
      onShow={(next) => setClicked({ run: listed.id, n: next, stepAskedAt: newest.stepAskedAt })}
    />
  );
  return (
    <FloatingRunList
      head={<RunHead run={newest} />}
      bar={`${position} · ${stateLabel}`}
      picture={
        // The key closes the large picture once another question's takes its place.
        <StepPicture
          key={step.picture?.requestId ?? n}
          environmentId={environmentId}
          threadId={run.threadId}
          step={step}
          source={source}
        />
      }
    >
      <div className="flex flex-col gap-2" data-harness-testing-run={newest.id}>
        {steps(newest)}
        <RunConfirmations run={newest} />
      </div>
      {older.length === 0 ? null : (
        <Collapsible open={olderOpen} onOpenChange={setOlderOpen}>
          <CollapsibleTrigger className="flex items-center gap-1.5 rounded-md text-xs text-label-secondary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-panel-open:[&_svg]:rotate-90">
            <ChevronRightIcon aria-hidden className="size-3" />
            {gt`Older runs (${{ count: older.length }})`}
          </CollapsibleTrigger>
          {/* The panel clips, and a selected row reaches past its run on both sides. */}
          <CollapsiblePanel className="-mx-1.5">
            {older.map((listed) => (
              <div
                key={listed.id}
                className="flex flex-col gap-2 px-1.5 pt-3"
                data-harness-testing-run={listed.id}
              >
                <div>
                  <div className="flex h-9 items-center border-b border-border">
                    <RunHead run={listed} />
                  </div>
                  {steps(listed)}
                </div>
                <RunConfirmations run={listed} />
              </div>
            ))}
            {truncated ? (
              <div className="px-1.5 pt-3">
                <OlderRunsMissing />
              </div>
            ) : null}
          </CollapsiblePanel>
        </Collapsible>
      )}
      {truncated && older.length === 0 ? <OlderRunsMissing /> : null}
    </FloatingRunList>
  );
}

function OlderRunsMissing() {
  return (
    <p className="text-xs text-label-secondary">
      <T>Older runs aren't listed.</T>
    </p>
  );
}

function RunHead({ run }: { readonly run: TestingRun }) {
  const passed = run.steps.filter((step) => step.state === "pass").length;
  const total = run.steps.length;
  return (
    <>
      <p className="grow font-mono text-2xs leading-3.5 font-medium text-label-primary">
        <T>
          Run <Var>{run.id}</Var>
        </T>
      </p>
      <p className="text-2xs leading-3.5 text-label-secondary">
        <T>
          <Var>{passed}</Var> of <Var>{total}</Var> passed
        </T>
      </p>
    </>
  );
}

function RunSteps({
  run,
  shown = null,
  onShow,
}: {
  readonly run: TestingRun;
  /** The step whose picture is shown. */
  readonly shown?: number | null;
  readonly onShow?: (n: number) => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <ol aria-label={gt`Testing steps`} className="flex flex-col">
      {run.steps.map((step) => (
        <li key={step.n} className="contents">
          <StepRow
            step={{ ...step, title: step.title === "" ? gt`Not asked yet` : step.title }}
            {...(step.at === null
              ? {}
              : { at: formatShortTimestamp(new Date(step.at).toISOString(), timestampFormat) })}
            {...(onShow === undefined || (step.title === "" && step.state === "pending")
              ? {}
              : { selected: step.n === shown, onSelect: () => onShow(step.n) })}
          />
        </li>
      ))}
    </ol>
  );
}

/** The owner's sign-off of the run and of its production check. */
function RunConfirmations({ run: { signOff, production } }: { readonly run: TestingRun }) {
  return (
    <>
      {signOff === null ? null : (
        <p className="text-xs text-label-secondary" data-harness-testing-signoff={signOff.state}>
          <span className="font-mono">smoke-pass {signOff.tree}</span> ·{" "}
          {signOff.state === "confirmed" ? (
            <T>You confirmed the PASS.</T>
          ) : signOff.state === "declined" ? (
            <T>You did not confirm the PASS.</T>
          ) : (
            <T>Waiting for your confirmation in Chat.</T>
          )}
        </p>
      )}
      {production === null ? null : (
        <p
          className="text-xs text-label-secondary"
          data-harness-testing-production={production.state}
        >
          {production.state === "confirmed" ? (
            <T>You confirmed the production check.</T>
          ) : production.state === "declined" ? (
            <T>You did not confirm the production check.</T>
          ) : (
            <T>The production check is waiting for your confirmation in Chat.</T>
          )}
        </p>
      )}
    </>
  );
}
