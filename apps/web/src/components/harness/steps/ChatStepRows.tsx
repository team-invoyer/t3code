import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTime } from "~/timestampFormat";

import { ticketCodeOf } from "../shell/sidebarSessions";
import { WaitingIconGlyph } from "../waiting/WaitingIcons";
import type { WaitingIcon } from "../waiting/waitingModel";
import { type ChatAtStep, keyOf } from "./nextSteps";
import { StepActions } from "./stepActions";
import { stepCopy } from "./stepCopy";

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

/** The chats that stand still until the owner acts, as Waiting on you and Today both list them. */
export function ChatStepRows({
  chats,
  notes,
  onReviewSettings,
}: {
  readonly chats: ReadonlyArray<ChatAtStep>;
  /** What else waits in a chat, by `keyOf`. */
  readonly notes?: ReadonlyMap<string, string> | undefined;
  readonly onReviewSettings?: ((threadId: string) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return chats.map(({ shell, chat }, index) => {
    const { step } = chat;
    const icon = iconOf(step);
    const copy = stepCopy(step, gt);
    const { title } = copy;
    const note = notes?.get(keyOf(shell));
    // A blocked ticket's reason often is the same batch of questions.
    const detail =
      [note !== undefined && copy.detail?.includes(note) ? null : note, copy.detail]
        .filter(Boolean)
        .join(" · ") || null;
    const threadRef = scopeThreadRef(shell.environmentId, shell.id);
    return (
      <div
        key={keyOf(shell)}
        className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border px-3 last:border-b-0"
        data-harness-chat-step={shell.id}
      >
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md",
            icon === "pullRequest" ? "bg-info-subtle text-info" : "bg-accent-subtle text-primary",
          )}
        >
          <WaitingIconGlyph icon={icon} />
        </span>
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(threadRef)}
          title={[title, detail].filter(Boolean).join(" · ")}
          className="flex h-full min-w-0 grow items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="w-23 shrink-0 truncate font-mono text-xs font-medium text-accent-text">
            {ticketCodeOf(shell) ?? shell.title}
          </span>
          <span className="min-w-0 grow truncate text-harness-nav font-medium text-label-primary">
            {title}
            {detail === null ? null : (
              <span className="text-xs font-normal text-label-secondary">{` · ${detail}`}</span>
            )}
          </span>
        </Link>
        <p className="w-18 shrink-0 text-right text-xs text-label-secondary max-lg:hidden">
          {formatRelativeTime(chat.since, now, m)?.value ?? ""}
        </p>
        <div className="flex shrink-0 justify-end gap-1.5 lg:min-w-52">
          <StepActions
            key={`${step.kind} ${chat.since} ${chat.asideUntil}`}
            threadRef={threadRef}
            chat={chat}
            place="row"
            primary={index === 0}
            onReviewSettings={
              onReviewSettings === undefined ? undefined : () => onReviewSettings(shell.id)
            }
          />
        </div>
      </div>
    );
  });
}
