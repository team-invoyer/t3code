import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { ChromeLiveFrame } from "./ChromeLiveFrame";
import { passedCount, useSmokeRunControls, type SmokeRun, type SmokeStep } from "./smokeData";

function CheckMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 8 8" className="size-2" fill="none">
      <path
        d="M1.5 4L3.2 5.7L6.5 2.3"
        stroke="var(--color-success)"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0" fill="none">
      <rect
        x="2.5"
        y="5.5"
        width="7"
        height="5"
        rx="1"
        stroke="var(--color-label-tertiary)"
        strokeWidth="1.2"
      />
      <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" stroke="var(--color-label-tertiary)" strokeWidth="1.2" />
    </svg>
  );
}

function PlanRow({ step }: { readonly step: SmokeStep }) {
  const gt = useGT();
  const current = step.state === "asking" || step.state === "paused";
  return (
    <li
      className={cn(
        // Size sits here, away from the title's colour classes, which tailwind-merge would let win.
        "flex h-6.5 shrink-0 items-center gap-2 rounded-harness-row px-2 text-harness-nav leading-4",
        step.state === "asking" && "bg-accent-subtle",
        step.state === "paused" && "bg-secondary",
      )}
      data-smoke-step={step.n}
      data-state={step.state}
      aria-current={current ? "step" : undefined}
    >
      {step.state === "pass" ? (
        <span className="flex size-3.5 shrink-0 items-center justify-center rounded-full border border-success">
          <CheckMark />
        </span>
      ) : step.state === "asking" ? (
        <span className="flex size-3.5 shrink-0 items-center justify-center rounded-full border-2 border-primary">
          <span className="size-1.5 rounded-full bg-primary" />
        </span>
      ) : step.state === "paused" ? (
        <span className="flex size-3.5 shrink-0 items-center justify-center rounded-full bg-input">
          <span className="size-1 rounded-xs bg-card" />
        </span>
      ) : (
        <span
          className={cn(
            "size-3.5 shrink-0 rounded-full border",
            step.state === "feedback" ? "border-warning" : "border-input",
          )}
        />
      )}
      <span className="w-4 shrink-0 font-mono text-2xs leading-3.5 text-label-tertiary">
        {step.n}
      </span>
      <span
        className={cn(
          "min-w-0 grow truncate",
          step.state === "pass" && "text-label-secondary",
          step.state === "asking" && "font-medium text-label-primary",
          step.state === "paused" && "font-medium text-label-tertiary",
          (step.state === "pending" || step.state === "feedback") && "text-label-primary",
        )}
      >
        {step.title}
      </span>
      {step.rerun ? (
        <span className="text-2xs leading-3.5 font-medium text-warning">{gt`rerun`}</span>
      ) : null}
      {step.state === "paused" ? (
        <span className="shrink-0 text-2xs leading-3.5 font-medium text-label-tertiary">
          {gt`paused`}
        </span>
      ) : null}
    </li>
  );
}

function RunBar({ run }: { readonly run: SmokeRun }) {
  const passed = passedCount(run);
  const total = run.steps.length;
  return (
    <div
      className="flex h-7 shrink-0 items-center gap-3.5 rounded-lg bg-muted px-2.5 text-2xs leading-3.5"
      data-harness-run-bar=""
    >
      <p className="font-mono whitespace-pre text-label-primary">
        <T>
          <Var>{run.branch}</Var> <span className="text-label-tertiary">·</span>{" "}
          <Var>{run.head}</Var> clean <span className="text-label-tertiary">· tree</span>{" "}
          <Var>{run.tree}</Var>
        </T>
      </p>
      <div className="h-3.5 w-px shrink-0 bg-border" />
      <div className="flex grow items-center gap-3">
        <span className="flex items-center gap-1 whitespace-pre text-label-primary">
          <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0">
            <circle cx="6" cy="6" r="6" fill="var(--color-success)" />
            <path
              d="M3.5 6.2L5.2 7.8L8.5 4.4"
              fill="none"
              stroke="var(--color-card)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <T>
            Tests <Var>{run.tests}</Var>
          </T>
        </span>
        <span
          className={cn(
            "flex items-center gap-1 font-medium whitespace-pre",
            run.chromeConnected ? "text-accent-text" : "text-destructive",
          )}
        >
          <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 shrink-0" fill="none">
            <circle cx="6" cy="6" r="5.3" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="6" cy="6" r="2.2" fill="currentColor" />
          </svg>
          {run.chromeConnected ? (
            <T>
              Testing steps <Var>{passed}</Var>/<Var>{total}</Var>
            </T>
          ) : (
            <T>
              Testing <Var>{passed}</Var>/<Var>{total}</Var> · blocked
            </T>
          )}
        </span>
        <span className="flex items-center gap-1 whitespace-pre text-label-tertiary">
          <LockIcon />
          <T>smoke-pass</T>
        </span>
        <span className="flex items-center gap-1 whitespace-pre text-label-tertiary">
          <LockIcon />
          <T>Push + PR</T>
        </span>
      </div>
      {run.fixes > 0 ? (
        <p className="whitespace-pre text-accent-text">
          <T>
            <Var>{run.fixes}</Var> fix this run
          </T>
        </p>
      ) : null}
    </div>
  );
}

function InfoCard({
  label,
  tone = "plain",
  children,
}: {
  readonly label: ReactNode;
  readonly tone?: "plain" | "muted" | "success";
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex basis-0 grow flex-col gap-1 rounded-harness-card border p-3",
        tone === "success" ? "border-success bg-success-subtle" : "border-border",
        tone === "muted" && "bg-muted",
      )}
    >
      <p
        className={cn(
          "text-3xs leading-3.5 font-semibold tracking-wide uppercase",
          tone === "success"
            ? "text-success"
            : tone === "muted"
              ? "text-label-tertiary"
              : "text-label-secondary",
        )}
      >
        {label}
      </p>
      <p
        className={cn("text-xs", tone === "muted" ? "text-label-secondary" : "text-label-primary")}
      >
        {children}
      </p>
    </div>
  );
}

/** Paper 09 / 09b: one smoke run, full width. No rail; the live view gets the room. */
export function SmokeRunPage({ run: initial }: { readonly run: SmokeRun }) {
  const gt = useGT();
  const { run, answer, reconnectChrome } = useSmokeRunControls(initial);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [note, setNote] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const passed = passedCount(run);
  const total = run.steps.length;
  const current = run.current;
  const blocked = !run.chromeConnected;

  const sendFeedback = () => {
    if (!note.trim()) return;
    answer({ kind: "feedback", note: note.trim() });
    setFeedbackOpen(false);
    setNote("");
  };

  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5" data-harness-smoke-run={run.id}>
        <HarnessTopBar
          title={gt`Testing run`}
          subtitle={
            <>
              {run.ticketCode} · {run.ticketTitle}
              {blocked ? (
                <span className="text-destructive">
                  {" · "}
                  <T>blocked: Chrome not connected</T>
                </span>
              ) : null}
            </>
          }
        />
        <div className="flex min-h-0 grow rounded-xl bg-card text-label-primary">
          <aside className="flex w-67 shrink-0 flex-col border-e border-border px-4 py-5">
            <div className="flex items-baseline">
              <h2 className="grow text-harness-nav leading-4.25 font-semibold">
                <T>
                  Plan · <Var>{total}</Var> steps
                </T>
              </h2>
              <p className="font-mono text-2xs leading-3.5 text-label-secondary">run {run.id}</p>
            </div>
            <div className="flex items-center gap-2.5 py-2">
              <div className="flex h-0.75 grow rounded-xs bg-secondary">
                <div
                  className="h-0.75 rounded-xs bg-success"
                  style={{ width: `${(passed / total) * 100}%` }}
                />
              </div>
              <p className="font-mono text-2xs leading-3.5 text-label-secondary">
                {passed}/{total}
              </p>
            </div>
            <ol aria-label={gt`Testing steps`} className="flex flex-col overflow-y-auto">
              {run.steps.map((step) => (
                <PlanRow key={step.n} step={step} />
              ))}
            </ol>
          </aside>
          <div className="flex min-w-0 grow flex-col gap-2 px-7 py-4">
            {blocked ? (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-harness-card border border-destructive bg-destructive-subtle px-3 py-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="size-4 shrink-0"
                    fill="none"
                  >
                    <circle
                      cx="8"
                      cy="8"
                      r="6.5"
                      stroke="var(--color-destructive)"
                      strokeWidth="1.4"
                    />
                    <path
                      d="M8 4.5V8.75"
                      stroke="var(--color-destructive)"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                    <circle cx="8" cy="11.25" r="0.9" fill="var(--color-destructive)" />
                  </svg>
                  <div className="flex flex-1 flex-col gap-0.5">
                    <p className="text-harness-nav leading-4 font-semibold text-destructive">
                      <T>
                        Your Chrome isn't connected. Testing steps only run in your real Chrome.
                      </T>
                    </p>
                    <p className="text-xs text-label-secondary">
                      <T>
                        Run <Var>{run.id}</Var> is blocked at step{" "}
                        <Var>{current?.n ?? passed + 1}</Var>. Nothing was skipped or passed.
                      </T>
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 ps-6.5">
                  <HarnessPillButton tone="destructive" onClick={reconnectChrome}>
                    <T>Reconnect Chrome</T>
                  </HarnessPillButton>
                  <HarnessPillButton
                    aria-expanded={helpOpen}
                    onClick={() => setHelpOpen((open) => !open)}
                  >
                    <T>How to connect</T>
                  </HarnessPillButton>
                </div>
                {helpOpen ? (
                  <p className="ps-6.5 text-xs text-label-secondary">
                    <T>
                      Open your Chrome, signed in to the Claude in Chrome extension on Main or the
                      BRC login, then press Reconnect Chrome.
                    </T>
                  </p>
                ) : null}
              </div>
            ) : null}
            <RunBar run={run} />
            {current ? (
              <>
                <div className="flex items-baseline gap-2.5">
                  <h2 className="shrink-0 text-harness-title font-semibold">{current.title}</h2>
                  <p className="text-xs text-label-secondary">
                    {blocked ? (
                      <T>
                        Step <Var>{current.n}</Var> of <Var>{total}</Var> · paused, waiting for your
                        Chrome
                      </T>
                    ) : current.criterion ? (
                      <T>
                        Step <Var>{current.n}</Var> of <Var>{total}</Var> · acceptance criterion{" "}
                        <Var>{current.criterion}</Var>
                      </T>
                    ) : (
                      <T>
                        Step <Var>{current.n}</Var> of <Var>{total}</Var>
                      </T>
                    )}
                  </p>
                </div>
                {current.action ? (
                  <p className="text-xs text-label-secondary">{current.action}</p>
                ) : null}
              </>
            ) : null}
            <ChromeLiveFrame
              connected={run.chromeConnected}
              account={run.account}
              capture={run.capture}
              pendingUrl={current?.url}
              stepNumber={current?.n ?? null}
            />
            {current ? (
              <div className="flex gap-2">
                <InfoCard label={gt`Expected`}>{current.expected}</InfoCard>
                {current.actual === null ? (
                  <InfoCard label={gt`Actual · not run`} tone="muted">
                    {blocked ? (
                      <T>Waits for your Chrome. No result until the step runs there.</T>
                    ) : (
                      <T>Running in your Chrome…</T>
                    )}
                  </InfoCard>
                ) : (
                  <InfoCard
                    label={current.matches ? gt`Actual · matches` : gt`Actual · differs`}
                    tone={current.matches ? "success" : "plain"}
                  >
                    {current.actual}
                  </InfoCard>
                )}
                <div
                  className="flex flex-1 items-center gap-2 rounded-harness-card border border-border p-3"
                  data-harness-step-prompt=""
                >
                  {blocked ? (
                    <div className="flex grow flex-col gap-0.5">
                      <p className="text-harness-nav leading-4 font-semibold">
                        <T>
                          Step <Var>{current.n}</Var> is paused
                        </T>
                      </p>
                      <p className="text-xs text-label-secondary">
                        <T>Starts in your Chrome when it reconnects.</T>
                      </p>
                    </div>
                  ) : feedbackOpen ? (
                    <>
                      <input
                        aria-label={gt`What is wrong?`}
                        autoFocus
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") sendFeedback();
                        }}
                        placeholder={gt`What is wrong?`}
                        className="h-7 min-w-0 grow rounded-full border border-input bg-card px-2.5 text-xs outline-none placeholder:text-label-tertiary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      />
                      <HarnessPillButton
                        tone="primary"
                        disabled={!note.trim()}
                        onClick={sendFeedback}
                      >
                        <T>Send</T>
                      </HarnessPillButton>
                    </>
                  ) : (
                    <>
                      <div className="flex grow flex-col gap-0.5">
                        <p className="text-harness-nav leading-4 font-semibold">
                          <T>
                            Does step <Var>{current.n}</Var> pass?
                          </T>
                        </p>
                        <p className="text-xs text-label-secondary">
                          <T>Your click is the answer.</T>
                        </p>
                      </div>
                      <HarnessPillButton
                        tone="primary"
                        disabled={current.actual === null}
                        onClick={() => answer({ kind: "pass" })}
                      >
                        <T>Pass</T>
                      </HarnessPillButton>
                      <HarnessPillButton
                        disabled={current.actual === null}
                        onClick={() => setFeedbackOpen(true)}
                      >
                        <T>Feedback</T>
                      </HarnessPillButton>
                    </>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
