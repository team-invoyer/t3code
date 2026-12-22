import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { ChromeLiveFrame } from "./ChromeLiveFrame";
import { passedCount, useSmokeRunControls, type SmokeRun, type SmokeStep } from "./smokeData";

export function StepRow({ step, at }: { readonly step: SmokeStep; readonly at?: string }) {
  const gt = useGT();
  const asking = step.state === "asking";
  const label = {
    pass: gt`Pass`,
    asking: gt`Asking`,
    pending: gt`Pending`,
    paused: gt`Paused`,
    feedback: gt`Feedback`,
  }[step.state];
  const withNote = step.note !== undefined;
  return (
    <div
      className={cn(
        "-mx-1.5 flex shrink-0 flex-col justify-center rounded-md px-1.5",
        withNote ? "h-11" : "h-9",
        asking && "bg-accent-subtle",
      )}
      data-smoke-step={step.n}
      data-state={step.state}
      aria-current={asking ? "step" : undefined}
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            step.state === "pass"
              ? "bg-success"
              : step.state === "feedback"
                ? "bg-warning"
                : asking
                  ? "bg-primary"
                  : "bg-input",
          )}
        />
        <span
          className={cn(
            "w-3.5 shrink-0 font-mono text-2xs",
            asking ? "text-accent-text" : "text-label-tertiary",
          )}
        >
          {step.n}
        </span>
        <span
          className={cn(
            "min-w-0 grow truncate text-xs",
            step.state === "pending" ? "text-label-tertiary" : "text-label-primary",
            asking && "font-medium",
          )}
        >
          {step.title}
        </span>
        {at === undefined ? null : (
          <span className="shrink-0 text-2xs text-label-tertiary">{at}</span>
        )}
        <span
          className={cn(
            "w-14 shrink-0 text-right text-2xs",
            step.state === "pass" && "font-medium text-success",
            step.state === "feedback" && "font-medium text-warning",
            asking && "font-medium text-accent-text",
            (step.state === "pending" || step.state === "paused") && "text-label-tertiary",
          )}
        >
          {label}
        </span>
      </div>
      {withNote ? (
        <p className="truncate ps-7 text-2xs leading-3.5 text-label-tertiary">{step.note}</p>
      ) : null}
    </div>
  );
}

/** G4b: the session's Smoke tab. Every answer is a click; the rail is hidden around it. */
export function SessionSmokeTab({ run: initial }: { readonly run: SmokeRun }) {
  const gt = useGT();
  const { run, answer, confirmPass, passConfirmed } = useSmokeRunControls(initial);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [note, setNote] = useState("");
  const passed = passedCount(run);
  const total = run.steps.length;
  const current = run.current;
  const allPassed = passed === total;

  const sendFeedback = () => {
    if (!note.trim()) return;
    answer({ kind: "feedback", note: note.trim() });
    setFeedbackOpen(false);
    setNote("");
  };

  return (
    <div className="flex min-h-0 grow gap-4 px-6 py-5" data-harness-smoke-tab="">
      <div className="flex w-92.5 shrink-0 flex-col gap-3 overflow-y-auto">
        <div className="flex shrink-0 flex-col rounded-harness-card border border-border px-3">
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
                <StepRow step={step} />
              </li>
            ))}
          </ol>
          <div className="flex h-9 shrink-0 items-center border-t border-border">
            <p className="text-2xs leading-3.5 text-label-secondary">
              <T>
                Browser ·{" "}
                <span className="font-medium text-label-primary">
                  your Chrome (Claude in Chrome), never headless
                </span>
              </T>
            </p>
          </div>
        </div>
        {feedbackOpen ? (
          <div className="flex shrink-0 flex-col gap-1">
            <label
              htmlFor="harness-smoke-feedback"
              className="text-2xs leading-3.5 font-medium text-label-tertiary"
            >
              <T>What is wrong?</T>
            </label>
            <div className="flex items-center gap-2">
              <input
                id="harness-smoke-feedback"
                autoFocus
                value={note}
                onChange={(event) => setNote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") sendFeedback();
                }}
                placeholder={gt`What is wrong?`}
                className="h-7 min-w-0 grow rounded-full border border-input bg-card px-2.5 text-xs text-label-primary outline-none placeholder:text-label-tertiary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
              <HarnessPillButton tone="primary" disabled={!note.trim()} onClick={sendFeedback}>
                <T>Send</T>
              </HarnessPillButton>
              <button
                type="button"
                className="cursor-pointer text-xs font-medium text-label-secondary"
                onClick={() => setFeedbackOpen(false)}
              >
                <T>Cancel</T>
              </button>
            </div>
          </div>
        ) : null}
        {allPassed ? (
          <div className="flex shrink-0 flex-col gap-1" data-harness-smoke-pass="">
            <p className="text-2xs leading-3.5 font-medium text-label-tertiary">
              <T>Final confirmation: your click counts the pass</T>
            </p>
            <div className="flex flex-col gap-2 rounded-harness-card border border-border bg-muted p-3">
              <p className="text-harness-nav leading-4.5 font-semibold text-label-primary">
                <T>
                  <span className="font-mono font-medium">
                    smoke-pass <Var>{run.passTree}</Var>
                  </span>{" "}
                  · <Var>{passed}</Var>/<Var>{total}</Var> Pass, review packet ready
                </T>
              </p>
              {passConfirmed === null ? (
                <div className="flex items-center gap-2">
                  <HarnessPillButton tone="success" onClick={() => confirmPass(true)}>
                    <T>Yes, PASS</T>
                  </HarnessPillButton>
                  <HarnessPillButton onClick={() => confirmPass(false)}>
                    <T>Not yet</T>
                  </HarnessPillButton>
                </div>
              ) : (
                <p className="text-xs text-label-secondary">
                  {passConfirmed ? <T>Your answer: PASS.</T> : <T>Your answer: not yet.</T>}
                </p>
              )}
            </div>
          </div>
        ) : null}
      </div>
      {current ? (
        <section
          aria-label={gt`Current step`}
          className="flex min-w-0 basis-0 grow flex-col gap-2 rounded-harness-card border border-primary p-3"
          data-harness-smoke-current={current.n}
        >
          <p className="font-mono text-2xs leading-3.5 text-label-tertiary">
            smoke-step {run.id} {current.n}/{total}
          </p>
          <h2 className="text-harness-nav leading-4.5 font-semibold text-label-primary">
            {current.title}
          </h2>
          {current.action ? (
            <div className="flex flex-col gap-0.5 text-xs text-label-secondary">
              <p>
                <span className="font-medium text-label-primary">
                  <T>Action</T>{" "}
                </span>
                {current.action}
              </p>
              <p>
                <span className="font-medium text-label-primary">
                  <T>Expected</T>{" "}
                </span>
                {current.expected}
              </p>
              <p>
                <span className="font-medium text-label-primary">
                  <T>Actual</T>{" "}
                </span>
                {current.actual ?? gt`Running in your Chrome…`}
              </p>
            </div>
          ) : (
            <p className="text-xs text-label-secondary">
              <T>Claude runs this step in your Chrome next.</T>
            </p>
          )}
          <ChromeLiveFrame
            connected={run.chromeConnected}
            account={run.account}
            capture={run.capture}
            stepNumber={current.n}
          />
          <div className="flex items-center gap-2">
            <HarnessPillButton
              tone="primary"
              disabled={current.actual === null || !run.chromeConnected}
              onClick={() => {
                setFeedbackOpen(false);
                answer({ kind: "pass" });
              }}
            >
              <T>Pass</T>
            </HarnessPillButton>
            <HarnessPillButton
              disabled={current.actual === null || !run.chromeConnected}
              onClick={() => setFeedbackOpen(true)}
            >
              <T>Feedback</T>
            </HarnessPillButton>
          </div>
        </section>
      ) : null}
    </div>
  );
}
