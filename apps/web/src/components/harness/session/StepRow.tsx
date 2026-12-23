import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import type { TestingStep, TestingStepState } from "./testingRun";

export function useStepStateLabel(state: TestingStepState): string {
  const gt = useGT();
  return {
    pass: gt`Pass`,
    asking: gt`Asking`,
    pending: gt`Pending`,
    feedback: gt`Feedback`,
  }[state];
}

const keepInSight = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

export function StepRow({
  step,
  at,
  selected = false,
  onSelect,
}: {
  readonly step: TestingStep;
  readonly at?: string;
  readonly selected?: boolean;
  readonly onSelect?: () => void;
}) {
  const asking = step.state === "asking";
  const label = useStepStateLabel(step.state);
  const withNote = step.note !== undefined;
  const Row = onSelect === undefined ? "div" : "button";
  return (
    <Row
      {...(onSelect === undefined
        ? {}
        : { type: "button" as const, onClick: onSelect, "aria-pressed": selected })}
      ref={selected ? keepInSight : undefined}
      className={cn(
        "-mx-1.5 flex shrink-0 flex-col justify-center rounded-md px-1.5",
        withNote ? "h-11" : "h-9",
        onSelect !== undefined &&
          "cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        // Where a row can be selected, the strong colour says which step is shown.
        (onSelect === undefined ? asking : selected) && "bg-accent-subtle",
      )}
      data-smoke-step={step.n}
      data-state={step.state}
      aria-current={asking ? "step" : undefined}
    >
      <span className="flex items-center gap-2">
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
            step.state === "pending" && "text-label-tertiary",
          )}
        >
          {label}
        </span>
      </span>
      {withNote ? (
        <span className="truncate ps-7 text-2xs leading-3.5 text-label-tertiary">{step.note}</span>
      ) : null}
    </Row>
  );
}
