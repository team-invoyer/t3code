import { useGT } from "gt-react";
import { CheckIcon, CircleIcon, LoaderCircleIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";

import type { CcdTurnState } from "../../ccdTurn";

/**
 * The pinned plan and the next-step card a Harness session draws with `update_plan` and
 * `wrap_up`, shown above the composer as Claude Code desktop shows them under the last message.
 */
export function CcdTurnShelf(props: {
  readonly state: CcdTurnState;
  /** Sends a button's label as the owner's message; null when this client cannot send. */
  readonly onReply: ((label: string) => Promise<void>) | null;
}) {
  const { plan, wrapUp } = props.state;
  if (plan === null && wrapUp === null) return null;
  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto" data-ccd-turn-shelf="">
      {plan === null ? null : <CcdPlanCard plan={plan} />}
      {wrapUp === null ? null : (
        <CcdWrapUpCard key={wrapUp.itemId} wrapUp={wrapUp} onReply={props.onReply} />
      )}
    </div>
  );
}

function CcdPlanCard({ plan }: { readonly plan: NonNullable<CcdTurnState["plan"]> }) {
  const gt = useGT();
  const done = plan.items.filter((item) => item.status === "completed").length;
  return (
    <section
      aria-label={gt`Task list`}
      className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
      data-ccd-plan=""
    >
      <p className="mb-1 flex items-center gap-2 font-medium text-muted-foreground">
        <span className="grow">{plan.intro ?? gt`Tasks`}</span>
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
            <span className="min-w-0">{item.content}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function CcdWrapUpCard({
  wrapUp,
  onReply,
}: {
  readonly wrapUp: NonNullable<CcdTurnState["wrapUp"]>;
  readonly onReply: ((label: string) => Promise<void>) | null;
}) {
  const gt = useGT();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const actions = wrapUp.actions.slice(0, 2);
  const reply = (label: string) => {
    if (onReply === null || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    onReply(label).then(
      // The card goes once the reply lands in the thread; until then it stays disabled.
      () => {},
      (failure: unknown) => {
        inFlight.current = false;
        setSending(false);
        setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
  };
  return (
    <section
      aria-label={gt`Next step`}
      className="rounded-lg border border-border bg-background p-3 text-xs"
      data-ccd-wrap-up=""
    >
      <p className="whitespace-pre-wrap text-foreground/85">{wrapUp.recap}</p>
      {wrapUp.ask === undefined ? null : <p className="mt-2 font-medium">{wrapUp.ask}</p>}
      {actions.length === 0 ? null : (
        <div className="mt-2 flex flex-wrap gap-2">
          {actions.map((action, index) => (
            <button
              key={action.label}
              type="button"
              disabled={sending || onReply === null}
              className={cn(
                "h-7 cursor-pointer rounded-md px-3 font-medium disabled:cursor-default disabled:opacity-55",
                index === 0
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-background text-foreground",
              )}
              onClick={() => reply(action.label)}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
      {error === null ? null : (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
