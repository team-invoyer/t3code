import { T, useGT, useLocale, Var } from "gt-react";

import { StepRow } from "../smoke/SessionSmokeTab";
import type { TestingRun } from "./testingRun";

/** The session's Testing tab, read-only: the owner answers each step in Chat. */
export function SessionTestingRun({ run }: { readonly run: TestingRun }) {
  const gt = useGT();
  const locale = useLocale();
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  const passed = run.steps.filter((step) => step.state === "pass").length;
  const total = run.steps.length;
  const signOff = run.signOff;
  return (
    <div
      className="flex min-h-0 grow flex-col gap-3 overflow-y-auto px-6 py-5"
      data-harness-testing-run={run.id}
    >
      <div className="flex w-full max-w-xl shrink-0 flex-col rounded-harness-card border border-border px-3">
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
                {...(step.at === null ? {} : { at: time.format(step.at) })}
              />
            </li>
          ))}
        </ol>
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
    </div>
  );
}
