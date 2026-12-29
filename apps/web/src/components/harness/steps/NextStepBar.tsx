import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isIndefiniteSnooze, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import { isOwnersStep } from "@t3tools/contracts/harnessSessions";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { cn } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";

import { HarnessPillButton } from "../session/HarnessPillButton";
import { hasOwnCard, useChatStep } from "./nextSteps";
import { StepActions } from "./stepActions";
import { stepCopy } from "./stepCopy";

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

/** What comes next in this chat, always above its message box: amber when it is the owner's. */
export function NextStepBar({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const chat = useChatStep(threadRef);
  if (chat === null || threadRef === null || hasOwnCard(chat.step)) return null;
  const { step, asideUntil, since } = chat;
  const { title, detail } = stepCopy(step, gt);
  const actions = (
    <StepActions
      // Another chat, or a new step, starts with fresh buttons and no open dialog.
      key={`${threadRef.threadId} ${step.kind} ${since} ${asideUntil}`}
      threadRef={threadRef}
      chat={chat}
      place="chat"
    />
  );
  if (isOwnersStep(step) && asideUntil === null) {
    return (
      <section
        aria-label={gt`Next step`}
        data-harness-next-step={step.kind}
        className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-harness-card bg-warning-subtle px-3 py-2.5"
      >
        <div className="flex min-w-0 grow basis-60 flex-col gap-0.5">
          <p className="text-2xs leading-3.5 font-semibold text-warning">
            <T>Your next step</T>
          </p>
          <p className="line-clamp-3 text-sm leading-5 font-semibold text-label-primary">{title}</p>
          {detail === null ? null : (
            <p className="line-clamp-2 text-xs text-label-secondary">{detail}</p>
          )}
        </div>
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
      className="mb-2 flex h-8.5 items-center gap-3 rounded-harness-card bg-muted px-3"
    >
      <div className="flex min-w-0 grow items-center gap-2.5">
        <p
          className={cn(
            "shrink-0 text-2xs font-semibold",
            done ? "text-success" : "text-label-secondary",
          )}
        >
          {asideUntil !== null ? (
            <AsideLabel until={asideUntil} />
          ) : done ? (
            gt({ context: "state of a finished ticket" })`Done`
          ) : (
            gt`Nothing for you`
          )}
        </p>
        <p className="min-w-0 truncate text-harness-nav font-medium text-label-primary">{title}</p>
        {detail === null ? null : (
          <p className="min-w-0 flex-1 truncate text-xs text-label-secondary">{detail}</p>
        )}
      </div>
      {actions}
      {done && asideUntil === null ? <ArchiveChatButton threadRef={threadRef} /> : null}
    </section>
  );
}
