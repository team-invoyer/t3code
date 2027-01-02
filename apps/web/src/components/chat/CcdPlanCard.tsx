import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ownerText } from "@t3tools/shared/ownerText";
import { showsTasks } from "@t3tools/shared/sessionLook";
import { useGT } from "gt-react";
import { CheckIcon, CircleIcon, LoaderCircleIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useQuietThreadVisibleTurnItemsValue } from "~/state/entities";

import type { pinnedPlan } from "../../ccdTurn";
import { useChatStep } from "../harness/steps/nextSteps";
import { selectPinnedPlan, selectPlanAtWork } from "./threadSelections";

type Plan = NonNullable<ReturnType<typeof pinnedPlan>>;
const doneOf = ({ items }: Plan) => items.filter(({ status }) => status === "completed").length;

/** The pinned plan a Harness session keeps with `update_plan`, shown above the composer. */
export function PinnedPlanCard({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const chat = useChatStep(threadRef);
  const tasks = chat?.tasks;
  // Only the server knows whether work in the background or in a sub-session goes on.
  const goesOn = tasks !== undefined && tasks.done < tasks.of;
  const plan = useQuietThreadVisibleTurnItemsValue(
    threadRef,
    goesOn ? selectPlanAtWork : selectPinnedPlan,
  );
  if (plan === null) return null;
  const count = { done: doneOf(plan), of: plan.items.length };
  return chat !== null && !showsTasks(chat.step, count) ? null : <CcdPlanCard plan={plan} />;
}

export function CcdPlanCard({ plan }: { readonly plan: Plan }) {
  const gt = useGT();
  const done = doneOf(plan);
  return (
    <section
      aria-label={gt`Task list`}
      className="mb-2 max-h-80 overflow-auto rounded-lg border border-border bg-background px-3 py-2 text-xs"
      data-ccd-plan=""
    >
      <p className="mb-1 flex items-center gap-2 font-medium text-muted-foreground">
        <span className="grow">{plan.intro === undefined ? gt`Tasks` : ownerText(plan.intro)}</span>
        <span className="tabular-nums">{`${done}/${plan.items.length}`}</span>
      </p>
      <ol className="flex flex-col gap-0.5">
        {plan.items.map((item, index) => (
          <li
            // oxlint-disable-next-line react/no-array-index-key -- plan steps have no id; the list is replaced whole
            key={index}
            className={cn(
              "flex items-start gap-2",
              item.status === "completed" && "text-muted-foreground line-through",
              item.status === "in_progress" && "font-medium",
            )}
            data-ccd-plan-status={item.status}
          >
            <span className="flex h-4 shrink-0 items-center">
              {item.status === "completed" ? (
                <CheckIcon aria-hidden className="size-3.5 text-success" />
              ) : item.status === "in_progress" ? (
                <LoaderCircleIcon aria-hidden className="size-3.5 text-primary" />
              ) : (
                <CircleIcon aria-hidden className="size-3.5 text-muted-foreground" />
              )}
            </span>
            <span className="min-w-0">{ownerText(item.content)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
