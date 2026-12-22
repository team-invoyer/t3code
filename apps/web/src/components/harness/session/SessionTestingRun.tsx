import type { EnvironmentId } from "@t3tools/contracts";
import type { HarnessQuestionsList } from "@t3tools/contracts/harnessQuestions";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import type { TurnItemDetailSource } from "~/state/queries";
import { formatShortTimestamp } from "~/timestampFormat";

import { StepPicture } from "./StepPicture";
import { StepRow } from "./StepRow";
import { testingRuns, type TestingRun } from "./testingRun";

interface PictureAccess {
  readonly environmentId: EnvironmentId | undefined;
  readonly source: TurnItemDetailSource | undefined;
}

/** The session's Testing tab, read-only: the owner answers each step in Chat or Interview. */
export function SessionTestingRuns({
  list,
  ...pictures
}: PictureAccess & { readonly list: HarnessQuestionsList }) {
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
  return (
    <div className="flex min-h-0 grow flex-col gap-6 overflow-y-auto px-6 py-5">
      {runs.map((run, index) => (
        <SessionTestingRun key={run.id} run={run} newest={index === 0} {...pictures} />
      ))}
      {list.truncated ? (
        <p className="text-xs text-label-secondary">
          <T>Older runs aren't listed.</T>
        </p>
      ) : null}
    </div>
  );
}

function SessionTestingRun({
  run,
  newest,
  environmentId,
  source,
}: PictureAccess & { readonly run: TestingRun; readonly newest: boolean }) {
  const gt = useGT();
  const [clicked, setClicked] = useState<{ readonly n: number; readonly askedAt: number } | null>(
    null,
  );
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const passed = run.steps.filter((step) => step.state === "pass").length;
  const total = run.steps.length;
  const { signOff, production } = run;
  // A click holds until the run asks again: nobody judges a step beside another one's picture.
  const held = clicked?.askedAt === run.askedAt ? clicked.n : null;
  // Each picture is a large download, so an older run waits for a click.
  const selected = environmentId === undefined ? null : (held ?? (newest ? run.lastAsked : null));
  const step = run.steps.find(({ n }) => n === selected);
  return (
    <div className="flex shrink-0 flex-col gap-3" data-harness-testing-run={run.id}>
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex max-w-xl min-w-0 grow basis-80 flex-col rounded-harness-card border border-border px-3">
          <div className="flex h-9 shrink-0 items-center border-b border-border">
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
          </div>
          <ol aria-label={gt`Testing steps`} className="contents">
            {run.steps.map((step) => (
              <li key={step.n} className="contents">
                <StepRow
                  step={{ ...step, title: step.title === "" ? gt`Not asked yet` : step.title }}
                  {...(step.at === null
                    ? {}
                    : {
                        at: formatShortTimestamp(new Date(step.at).toISOString(), timestampFormat),
                      })}
                  {...(environmentId === undefined ||
                  (step.title === "" && step.state === "pending")
                    ? {}
                    : {
                        selected: step.n === selected,
                        onSelect: () => setClicked({ n: step.n, askedAt: run.askedAt }),
                      })}
                />
              </li>
            ))}
          </ol>
        </div>
        {environmentId === undefined || step === undefined ? null : (
          // The key closes the large picture once another question's takes its place.
          <StepPicture
            key={step.picture?.requestId ?? step.n}
            environmentId={environmentId}
            threadId={run.threadId}
            step={step}
            source={source}
          />
        )}
      </div>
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
    </div>
  );
}
