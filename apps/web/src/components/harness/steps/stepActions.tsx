import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveSnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import { ownPullRequest } from "@t3tools/contracts/tickets";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useThreadActions } from "~/hooks/useThreadActions";
import { newMessageId } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import { wrapUpReplyMessageId } from "../../../ccdTurn";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { MergeButton } from "../session/MergeButton";
import { useThreadMerge } from "../session/sessionData";

/** Up to here two wrap-up buttons fit a list row; longer ones are answered in the chat. */
const ROW_LABELS_MAX = 24;

/** 9:00 the next time it is morning: today's for a night owl, else tomorrow's. */
export function nextMorning(now: Date): string {
  const day = now.getHours() < 5 ? "today" : "tomorrow";
  return resolveSnoozePreset({ kind: "at", day, time: "09:00" }, now)!.snoozedUntil;
}

/**
 * One click at a time: a second one while the first is under way, or after it worked, does
 * nothing. The buttons come back with the chat's next step, or with an error.
 */
function useSingleClick() {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const run = (title: string, work: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void work().then((result) => {
      if (result._tag === "Success") return;
      inFlight.current = false;
      setBusy(false);
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      });
    });
  };
  return { busy, run };
}

/**
 * What the owner can do about a chat's step. `chat`: inside the chat, where opening it is no
 * action; `row`: in a list. Give it a key that changes with the step. A click sends its label as
 * a click, which the server never takes as an approval; only `MergeButton` merges.
 */
export function StepActions({
  threadRef,
  chat,
  place,
  primary = true,
  onReviewSettings,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly chat: HarnessChatStep;
  readonly place: "chat" | "row";
  /** Draws the main button filled. */
  readonly primary?: boolean;
  /** Opens the folder's settings here; otherwise the button leads to Waiting on you. */
  readonly onReviewSettings?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { step } = chat;
  const { busy, run } = useSingleClick();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const { snoozeThread, unsnoozeThread } = useThreadActions();
  const mayOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const runtimeMode = useQuietThreadShellSelector(threadRef, (shell) => shell?.runtimeMode ?? null);
  const projectId = useQuietThreadShellSelector(threadRef, (shell) => shell?.projectId ?? null);
  const pullRequest = useQuietThreadShellSelector(threadRef, (shell) =>
    shell === null ? null : (ownPullRequest(shell.pullRequests) ?? null),
  );
  const merge = useThreadMerge(threadRef);
  const size = place === "chat" ? "h-6.5 px-3" : undefined;
  const main = primary ? "primary" : "outline";

  const send = (label: string) => {
    if (runtimeMode === null) return;
    run(gt`Could not send the reply.`, () =>
      startTurn({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          message: {
            messageId: wrapUpReplyMessageId(newMessageId()),
            role: "user",
            text: label,
            attachments: [],
          },
          runtimeMode,
          interactionMode: DEFAULT_INTERACTION_MODE,
          dispatchMode: "queue",
        },
      }),
    );
  };
  // What goes to the agent stays English, whatever the button reads.
  const reply = (label: string, tone: "primary" | "outline", text = label) => (
    <HarnessPillButton
      key={label}
      tone={tone}
      className={size}
      disabled={busy || !mayOperate}
      onClick={() => send(text)}
    >
      <span className="max-w-56 truncate">{label}</span>
    </HarnessPillButton>
  );
  const later = (
    <HarnessPillButton
      className={size}
      disabled={busy || !mayOperate}
      onClick={() =>
        run(gt`Could not put the chat aside`, () =>
          snoozeThread(threadRef, nextMorning(new Date())),
        )
      }
    >
      {gt`Later`}
    </HarnessPillButton>
  );
  const open = (label: string, tone: "primary" | "outline" = "outline", className?: string) =>
    place === "chat" ? null : (
      <HarnessPillButton
        tone={tone}
        className={className}
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          })
        }
      >
        {label}
      </HarnessPillButton>
    );

  if (chat.asideUntil !== null) {
    return (
      <HarnessPillButton
        disabled={busy || !mayOperate}
        onClick={() => run(gt`Could not bring the chat back`, () => unsnoozeThread(threadRef))}
      >
        {gt`Bring back`}
      </HarnessPillButton>
    );
  }
  switch (step.kind) {
    case "request":
      if (step.request !== "settings") {
        return open(step.request === "questions" ? gt`Answer` : gt`Open chat`, main);
      }
      return (
        <HarnessPillButton
          tone={main}
          className={size}
          onClick={() =>
            onReviewSettings === undefined ? void navigate({ to: "/waiting" }) : onReviewSettings()
          }
        >
          {gt`Review settings`}
        </HarnessPillButton>
      );
    case "ask": {
      const [first, second] = step.actions;
      const fits = step.actions.join("").length <= ROW_LABELS_MAX;
      if (first === undefined || (place === "row" && !(fits && mayOperate))) {
        return open(gt`Open chat`, main);
      }
      return (
        <>
          {second === undefined ? null : reply(second, "outline")}
          {reply(first, main)}
        </>
      );
    }
    case "merge":
      return (
        <>
          {later}
          {place === "row" ? (
            // The row itself opens the chat where there is no room for three buttons.
            open(gt`Open chat`, "outline", "max-lg:hidden")
          ) : pullRequest === null || projectId === null ? null : (
            <HarnessPillButton
              className={size}
              onClick={() =>
                useRightPanelStore.getState().openPullRequest(threadRef, {
                  projectId,
                  host: pullRequest.host,
                  repository: pullRequest.repository,
                  number: pullRequest.number,
                  url: pullRequest.url,
                  detailTab: "code",
                })
              }
            >
              {gt`See the changes`}
            </HarnessPillButton>
          )}
          {merge === null ? null : <MergeButton {...merge} tone={main} className={size} />}
        </>
      );
    case "stuck":
    case "mergeBlocked":
    case "unblock":
      return open(gt`Open chat`, main);
    case "stage":
      return (
        <>
          {later}
          {reply(gt`Continue`, main, "Continue")}
        </>
      );
    case "units":
      return (
        <Link
          to="/units"
          className="flex h-6 shrink-0 items-center rounded-full border border-input bg-card px-3 text-xs font-medium text-label-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {gt`See them`}
        </Link>
      );
    default:
      return null;
  }
}
