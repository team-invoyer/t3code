import {
  type StagePart,
  stageParts,
  type StageSegment,
} from "@t3tools/client-runtime/harness/ticket-detail";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

const SEGMENT_CLASS: Record<StageSegment, string> = {
  done: "bg-success",
  current: "bg-primary",
  blocked: "bg-destructive",
  empty: "bg-secondary",
};

export function TicketStageBar(props: {
  readonly stage: number;
  readonly stageBeforeBlock: number | null;
}) {
  const gt = useGT();
  const parts = stageParts(props.stage, props.stageBeforeBlock);
  const titles = [gt`1 · Brainstorm`, gt`2 · Coding`, gt`3 · Testing & shipping`];
  const range = (part: StagePart) =>
    part.state === "blocked"
      ? `${props.stageBeforeBlock} → ${props.stage}`
      : part.state === "current"
        ? `${props.stage}`
        : part.state === "done"
          ? `${part.first}–${part.last} ✓`
          : `${part.first}–${part.last}`;
  return (
    <ol
      className="flex gap-4 pt-4 max-xl:flex-col max-xl:gap-3"
      aria-label={gt`Stage ${{ stage: props.stage }}`}
    >
      {parts.map((part) => (
        <li
          key={part.part}
          className="grid basis-0 grid-cols-[auto_1fr_auto] items-baseline gap-x-3 gap-y-1.5 max-xl:basis-auto xl:grid-cols-[1fr_auto]"
          style={{ flexGrow: part.segments.length }}
          data-part-state={part.state}
        >
          <div className="col-span-full flex gap-0.75">
            {part.segments.map((segment) => (
              <div
                key={segment.step}
                className={cn("h-1 grow rounded-xs", SEGMENT_CLASS[segment.state])}
                data-segment={segment.state}
              />
            ))}
          </div>
          <p
            className={cn(
              "text-xs whitespace-nowrap max-xl:min-w-34",
              part.state === "future" ? "text-label-secondary" : "font-semibold text-label-primary",
            )}
          >
            {titles[part.part - 1]}
          </p>
          <p
            className={cn(
              "font-mono text-2xs leading-3.5 whitespace-nowrap",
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
        </li>
      ))}
    </ol>
  );
}
