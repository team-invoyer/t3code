import { ticketCodeOf, ticketTitleIn } from "@t3tools/client-runtime/harness/ticket-code";
import type { WaitingIcon } from "@t3tools/client-runtime/harness/waiting-items";
import { type ChatAtStep, keyOf } from "@t3tools/client-runtime/harness/next-steps";
import { isLiveBroken, stepCopy } from "@t3tools/client-runtime/harness/step-copy";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatAge } from "../formatAge";

import { useComputerLabel, useComputers } from "../computers";
import { WaitingIconGlyph } from "../waiting/WaitingIcons";
import { StepActions } from "./stepActions";

function iconOf(step: HarnessNextStep): WaitingIcon {
  switch (step.kind) {
    case "merge":
    case "mergeBlocked":
      return "pullRequest";
    case "stage":
      return "play";
    case "request":
      return step.request === "questions" || step.request === "guest" ? "question" : "shield";
    default:
      return "question";
  }
}

/** Where a row's thing is, once there are several computers. */
export function ComputerName({
  name,
  className,
}: {
  readonly name: string;
  readonly className?: string;
}) {
  return (
    <span
      className={cn("max-w-44 shrink-0 truncate text-xs text-label-tertiary", className)}
      data-harness-row-computer=""
    >
      {name}
    </span>
  );
}

/** The chats that stand still until the owner acts, as Waiting on you and Today both list them. */
export function ChatStepRows({
  chats,
  notes,
  onReviewSettings,
}: {
  readonly chats: ReadonlyArray<ChatAtStep>;
  /** What else waits in a chat, by `keyOf`. */
  readonly notes?: ReadonlyMap<string, string> | undefined;
  readonly onReviewSettings?: ((held: ScopedThreadRef) => void) | undefined;
}) {
  const m = useMessages();
  const computers = useComputers();
  const labelOf = useComputerLabel();
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return chats.map(({ shell, chat }, index) => {
    const { step } = chat;
    const icon = iconOf(step);
    const broken = isLiveBroken(step);
    const copy = stepCopy(step, m);
    const { title } = copy;
    const note = notes?.get(keyOf(shell));
    // A blocked ticket's reason often is the same batch of questions.
    const detail =
      [note !== undefined && copy.detail?.includes(note) ? null : note, copy.detail]
        .filter(Boolean)
        .join(" · ") || null;
    const threadRef = scopeThreadRef(shell.environmentId, shell.id);
    const code = ticketCodeOf(shell);
    const name = code === null ? null : ticketTitleIn([shell], code);
    // The folder whose settings wait can be a sub-session's.
    const from = step.kind === "request" ? step.from?.threadId : undefined;
    const held = from === undefined ? threadRef : { ...threadRef, threadId: from as ThreadId };
    const computer =
      computers.length > 1
        ? computers.find(({ environmentId }) => environmentId === shell.environmentId)
        : undefined;
    return (
      <div
        key={keyOf(shell)}
        className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border px-3 last:border-b-0"
        data-harness-chat-step={shell.id}
      >
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md",
            broken
              ? "bg-destructive-subtle text-destructive"
              : icon === "pullRequest"
                ? "bg-info-subtle text-info"
                : "bg-accent-subtle text-primary",
          )}
        >
          <WaitingIconGlyph icon={icon} />
        </span>
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(threadRef)}
          title={[code ?? shell.title, name, title, detail].filter(Boolean).join(" · ")}
          className="flex h-full min-w-0 grow items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="w-23 shrink-0 truncate text-xs text-label-secondary sm:w-40 lg:w-60 xl:w-72">
            <span className="font-mono font-medium text-accent-text">{code ?? shell.title}</span>
            {name === null ? null : ` · ${name}`}
          </span>
          <span
            className={cn(
              "min-w-0 grow truncate text-harness-nav font-medium",
              broken ? "text-destructive" : "text-label-primary",
            )}
          >
            {title}
            {detail === null ? null : (
              <span className={cn("text-xs font-normal", broken || "text-label-secondary")}>
                {` · ${detail}`}
              </span>
            )}
          </span>
        </Link>
        {computer === undefined ? null : <ComputerName name={labelOf(computer)} />}
        <p className="w-18 shrink-0 text-right text-xs text-label-secondary max-lg:hidden">
          {formatAge(chat.since, now, m)}
        </p>
        <div className="flex shrink-0 justify-end gap-1.5 lg:min-w-52">
          <StepActions
            key={`${step.kind} ${chat.since} ${chat.asideUntil}`}
            threadRef={threadRef}
            chat={chat}
            place="row"
            primary={index === 0}
            onReviewSettings={
              onReviewSettings === undefined ? undefined : () => onReviewSettings(held)
            }
          />
        </div>
      </div>
    );
  });
}
