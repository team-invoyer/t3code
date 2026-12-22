import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { stageParts, type StagePart, type StageSegment } from "./ticketDetail.logic";

const SEGMENT_CLASS: Record<StageSegment, string> = {
  done: "bg-success",
  current: "bg-primary",
  blocked: "bg-destructive",
  empty: "bg-secondary",
};

export function TicketStageBar(props: {
  readonly stage: number;
  readonly stageBeforeBlock: number | null;
  readonly stageLabel: string | null;
  readonly blockedReason: string | null;
}) {
  const gt = useGT();
  const parts = stageParts(props.stage, props.stageBeforeBlock);
  const titles = [gt`1 · Brainstorm`, gt`2 · Coding`, gt`3 · Testing & shipping`];
  const plans = [
    gt`Scope, spec, plan, coding-start confirmation`,
    gt`Units, tests, council`,
    gt`Testing, sign-off, PR, deploy, production testing`,
  ];
  const note = (part: StagePart) =>
    part.state === "blocked"
      ? (props.blockedReason ?? gt`Blocked on you`)
      : part.state === "current"
        ? (props.stageLabel ?? plans[part.part - 1])
        : part.state === "done"
          ? gt`Done`
          : plans[part.part - 1];
  const range = (part: StagePart) =>
    part.state === "blocked"
      ? `${props.stageBeforeBlock} → ${props.stage}`
      : part.state === "current"
        ? `${props.stage}`
        : part.state === "done"
          ? `${part.first}–${part.last} ✓`
          : `${part.first}–${part.last}`;
  return (
    <ol className="flex gap-4 pt-4" aria-label={gt`Stage ${{ stage: props.stage }}`}>
      {parts.map((part) => (
        <li
          key={part.part}
          className="flex basis-0 flex-col gap-1.5"
          style={{ flexGrow: part.segments.length }}
          data-part-state={part.state}
        >
          <div className="flex gap-0.75">
            {part.segments.map((segment) => (
              <div
                key={segment.step}
                className={cn("h-1 grow rounded-xs", SEGMENT_CLASS[segment.state])}
                data-segment={segment.state}
              />
            ))}
          </div>
          <div className="flex items-center">
            <p
              className={cn(
                "grow text-xs",
                part.state === "future"
                  ? "text-label-secondary"
                  : "font-semibold text-label-primary",
              )}
            >
              {titles[part.part - 1]}
            </p>
            <p
              className={cn(
                "font-mono text-2xs leading-3.5",
                part.state === "done"
                  ? "text-success"
                  : part.state === "blocked"
                    ? "text-destructive"
                    : part.state === "current"
                      ? "text-accent-text"
                      : "text-label-tertiary",
              )}
            >
              {range(part)}
            </p>
          </div>
          <p
            className={cn(
              "truncate text-2xs leading-3.5",
              part.state === "future" ? "text-label-tertiary" : "text-label-secondary",
            )}
          >
            {note(part)}
          </p>
        </li>
      ))}
    </ol>
  );
}
