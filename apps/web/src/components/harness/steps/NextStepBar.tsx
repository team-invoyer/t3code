import { useAtomValue } from "@effect/atom-react";
import { hasOwnCard } from "@t3tools/client-runtime/harness/next-steps";
import {
  isLiveBroken,
  saysNothing,
  stepCopy,
  waitsForOwner,
} from "@t3tools/client-runtime/harness/step-copy";
import { testOfChat } from "@t3tools/client-runtime/harness/tests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isIndefiniteSnooze, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { cn } from "~/lib/utils";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { testsAtom } from "../tests/testsData";
import { useChatStep } from "./nextSteps";
import { ChatStoppedAt, StepActions } from "./stepActions";

function AsideLabel({ until }: { readonly until: string }) {
  const gt = useGT();
  const messages = useMessages();
  const now = `${useNowMinute()}:00.000Z`;
  if (isIndefiniteSnooze(until) || Date.parse(until) <= Date.parse(now)) return gt`Put aside`;
  return gt`Put aside, ${{ remaining: snoozeWakeLabel(until, { now }, messages) }} left`;
}

/** The menu's Archive thread. It also tidies the ticket's folder. */
function ArchiveChatButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { readMenu } = useThreadActionMenu({ threadRef, projectCwd: null });
  const mayOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  return (
    <HarnessPillButton
      className="h-6.5 px-3"
      disabled={busy || !mayOperate}
      onClick={() => {
        const menu = readMenu();
        if (menu === null) return;
        setBusy(true);
        void menu.run("archive").finally(() => setBusy(false));
      }}
    >
      {gt`Archive chat`}
    </HarnessPillButton>
  );
}

/**
 * What comes next in this chat, always above its message box: amber when it is the owner's. Its
 * colors are thin, so they lie on the card's: the chat scrolls behind it.
 */
export function NextStepBar({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const m = useMessages();
  const chat = useChatStep(threadRef);
  const asksHere = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.hasPendingApprovals === true,
  );
  const isOnCard = useAtomValue(
    testsAtom,
    ({ tests }) => threadRef !== null && testOfChat(tests, threadRef) !== null,
  );
  if (chat === null || threadRef === null || hasOwnCard(chat.step)) return null;
  // Asked in its ticket's chat, but the owner opened the sub-session, which has the card as well.
  if (chat.asksIn !== undefined && asksHere) return null;
  const { step, asideUntil, since } = chat;
  if (asideUntil === null && saysNothing(step)) return null;
  // The card of its test says that it waits for the checks, and has the way out.
  if (step.kind === "none" && step.waitsForChecks !== undefined && isOnCard) return null;
  const { title, detail } = stepCopy(step, m);
  const actions = (
    <StepActions
      // Another chat, or a new step, starts with fresh buttons and no open dialog.
      key={`${threadKey(threadRef)} ${step.kind} ${since} ${asideUntil}`}
      threadRef={threadRef}
      chat={chat}
      place="chat"
    />
  );
  const broken = isLiveBroken(step);
  if (waitsForOwner(chat)) {
    return (
      <section
        aria-label={gt`Next step`}
        data-harness-next-step={step.kind}
        className={cn(
          "mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-harness-card bg-card bg-linear-to-r px-3 py-2.5",
          broken
            ? "from-destructive-subtle to-destructive-subtle"
            : "from-warning-subtle to-warning-subtle",
        )}
      >
        <div className="flex min-w-0 grow basis-60 flex-col gap-0.5">
          <p
            className={cn(
              "line-clamp-3 text-sm leading-5 font-semibold",
              broken ? "text-destructive" : "text-label-primary",
            )}
          >
            {title}
          </p>
          {detail === null ? null : (
            <p
              className={cn(
                "text-xs",
                broken ? "text-destructive" : "line-clamp-2 text-label-secondary",
              )}
            >
              {detail}
            </p>
          )}
        </div>
        {step.liveStopped === undefined ? null : (
          <div className="basis-full">
            <ChatStoppedAt threadRef={threadRef} command={step.liveStopped.command} />
          </div>
        )}
        <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-3">
          {actions}
        </div>
      </section>
    );
  }
  const done = step.kind === "done";
  return (
    <section
      aria-label={gt`Next step`}
      data-harness-next-step={asideUntil === null ? step.kind : "aside"}
      className={cn(
        "mb-2 flex h-8.5 items-center gap-3 rounded-harness-card bg-card bg-linear-to-r px-3",
        broken ? "from-destructive-subtle to-destructive-subtle" : "from-muted to-muted",
      )}
    >
      <div className="flex min-w-0 grow items-center gap-2.5">
        {asideUntil === null ? null : (
          <p className="shrink-0 text-2xs font-semibold text-label-secondary">
            <AsideLabel until={asideUntil} />
          </p>
        )}
        <p
          className={cn(
            "min-w-0 truncate text-harness-nav font-medium",
            broken ? "text-destructive" : done ? "text-success" : "text-label-primary",
          )}
        >
          {title}
        </p>
        {detail === null ? null : (
          <p
            className={cn(
              "min-w-0 flex-1 truncate text-xs",
              broken ? "text-destructive" : "text-label-secondary",
            )}
          >
            {detail}
          </p>
        )}
      </div>
      {actions}
      {done && asideUntil === null ? <ArchiveChatButton threadRef={threadRef} /> : null}
    </section>
  );
}
