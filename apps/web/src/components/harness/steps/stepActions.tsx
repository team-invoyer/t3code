import { useAtomValue } from "@effect/atom-react";
import { liveStepOf } from "@t3tools/client-runtime/harness/test-card";
import { ticketCodeOf } from "@t3tools/client-runtime/harness/ticket-code";
import { ownerText } from "@t3tools/shared/ownerText";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isLiveBroken,
  stepRequest,
  subSessionToOpen,
} from "@t3tools/client-runtime/harness/step-copy";
import { nextMorning, wrapUpReplyMessageId } from "@t3tools/client-runtime/harness/step-reply";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import type { HarnessSettingsCard } from "@t3tools/contracts/harnessWaiting";
import { ownPullRequest } from "@t3tools/contracts/tickets";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { type ComponentProps, useRef, useState } from "react";

import { Dialog } from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { useThreadActions } from "~/hooks/useThreadActions";
import { newMessageId } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import { TakeBackButton } from "../tests/LiveStepNotice";
import { takeBackTest, useTestOfTicket } from "../tests/testsData";
import { useOfflineComputer, usePickComputer } from "../computers";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { MergeButton } from "../session/MergeButton";
import { useThreadMerge } from "../session/sessionData";
import { settingsCardsQuery, useWaitingWrites } from "../waiting/harnessWaitingData";
import { useRecordVisit } from "../useRecordVisit";
import { SettingsDialogBody } from "../waiting/SettingsDialogBody";

/** Up to here two wrap-up buttons fit a list row; longer ones are answered in the chat. */
const ROW_LABELS_MAX = 24;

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

/** The folder that holds a session, its hooks and permissions approved where the chat asks for it. */
function ReviewFolder({
  environmentId,
  threadId,
  disabled,
  ...button
}: {
  readonly environmentId: EnvironmentId;
  /** The session that is held. */
  readonly threadId: string;
} & Pick<ComponentProps<typeof HarnessPillButton>, "tone" | "className" | "disabled">) {
  const gt = useGT();
  const navigate = useNavigate();
  const { approveSettings } = useWaitingWrites();
  const list = useEnvironmentQuery(settingsCardsQuery({ environmentId, input: {} }));
  const card = list.data?.find(({ threadIds }) => threadIds.includes(threadId));
  const [seen, setSeen] = useState<HarnessSettingsCard | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <HarnessPillButton
        {...button}
        disabled={disabled === true || (card === undefined && list.isPending)}
        onClick={() => (card === undefined ? void navigate({ to: "/waiting" }) : setSeen(card))}
      >
        {gt`Review settings`}
      </HarnessPillButton>
      <Dialog open={seen !== null} onOpenChange={(open) => open || setSeen(null)}>
        {seen === null ? null : (
          <SettingsDialogBody
            card={seen}
            busy={busy}
            onApprove={() => {
              setBusy(true);
              void approveSettings(environmentId, seen).finally(() => {
                setBusy(false);
                setSeen(null);
              });
            }}
          />
        )}
      </Dialog>
    </>
  );
}

/** In its chat too the owner stops a test that waits for the other computer. */
function ChatTakeBack({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = threadRef;
  const code = useQuietThreadShellSelector(threadRef, (shell) =>
    shell === null ? null : ticketCodeOf(shell),
  );
  const test = useTestOfTicket(environmentId, code)?.test;
  const mayTakeBack = useAtomValue(takeBackTest.permissionAtom(environmentId));
  const takeBack = useAtomCommand(takeBackTest, { reportFailure: false });
  const offline = useOfflineComputer(environmentId) !== null;
  const words = test === undefined ? undefined : liveStepOf(test, m)?.takeBack;
  if (test?.liveStep === undefined || words === undefined) return null;
  const { ticket, run, liveStep } = test;
  return (
    <TakeBackButton
      since={liveStep.since}
      words={words}
      takeBack={
        offline || !mayTakeBack ? null : () => takeBack({ environmentId, input: { ticket, run } })
      }
      onResult={(result) => {
        if (result._tag === "Success") {
          if (result.value.said !== undefined) {
            toastManager.add({ type: "success", title: result.value.said });
          }
          return;
        }
        toastManager.add({
          type: "error",
          title: gt`It could not be taken back`,
          description: atomCommandFailureMessage(result, m),
        });
      }}
    />
  );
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
  const m = useMessages();
  const navigate = useNavigate();
  const { step } = chat;
  const click = useSingleClick();
  const recordVisit = useRecordVisit();
  // An open chat records its own visits.
  const acted = () => {
    if (place === "row") recordVisit(threadRef);
  };
  const run: typeof click.run = (title, work) =>
    click.run(title, async () => {
      const result = await work();
      if (result._tag === "Success") acted();
      return result;
    });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const { snoozeThread, unsnoozeThread } = useThreadActions();
  const mayOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const runtimeMode = useQuietThreadShellSelector(threadRef, (shell) => shell?.runtimeMode ?? null);
  const projectId = useQuietThreadShellSelector(threadRef, (shell) => shell?.projectId ?? null);
  const pullRequest = useQuietThreadShellSelector(threadRef, (shell) =>
    shell === null ? null : (ownPullRequest(shell.pullRequests) ?? null),
  );
  const merge = useThreadMerge(threadRef);
  const offline = useOfflineComputer(threadRef.environmentId) !== null;
  const pickComputer = usePickComputer();
  const off = click.busy || !mayOperate || offline;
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
      disabled={off}
      onClick={() => send(text)}
    >
      <span className="max-w-56 truncate">{ownerText(label)}</span>
    </HarnessPillButton>
  );
  // A broken live version is nothing to put off, whatever the chat does about it.
  const later = isLiveBroken(step) ? null : (
    <HarnessPillButton
      className={size}
      disabled={off}
      onClick={() =>
        run(gt`Could not put the chat aside`, () =>
          snoozeThread(threadRef, nextMorning(new Date())),
        )
      }
    >
      {gt`Later`}
    </HarnessPillButton>
  );
  const open = (
    label: string,
    tone: "primary" | "outline" = "outline",
    { className, tab }: { readonly className?: string; readonly tab?: "testing" } = {},
  ) =>
    place === "chat" ? null : (
      <HarnessPillButton
        tone={tone}
        className={className}
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
            ...(tab === undefined ? {} : { search: { sessionTab: tab } }),
          })
        }
      >
        {label}
      </HarnessPillButton>
    );

  if (chat.asideUntil !== null) {
    return (
      <HarnessPillButton
        disabled={off}
        onClick={() => run(gt`Could not bring the chat back`, () => unsnoozeThread(threadRef))}
      >
        {gt`Bring back`}
      </HarnessPillButton>
    );
  }
  const asker = place === "chat" ? subSessionToOpen(step, m) : null;
  if (asker !== null) {
    return (
      <HarnessPillButton
        tone={main}
        className={size}
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(
              scopeThreadRef(threadRef.environmentId, ThreadId.make(asker.threadId)),
            ),
          })
        }
      >
        {asker.label}
      </HarnessPillButton>
    );
  }
  const request = stepRequest(step, m);
  if (request !== null && (place === "chat" || mayOperate)) {
    return reply(request.label, step.kind === "none" ? "outline" : main, request.asks);
  }
  switch (step.kind) {
    case "request":
      // The Testing tab has room for its pictures.
      if (step.signoff === "test-ok" || step.signoff === "go-live") {
        const label =
          step.signoff === "test-ok"
            ? gt({ context: "verb, opens a finished test" })`Check it`
            : gt`Put it live`;
        return open(label, main, { tab: "testing" });
      }
      if (step.request !== "settings") {
        const answer = step.request === "questions" && step.from === undefined;
        return open(answer ? gt`Answer` : gt`Open chat`, main);
      }
      if (place === "chat") {
        return (
          <ReviewFolder
            environmentId={threadRef.environmentId}
            threadId={step.from?.threadId ?? threadRef.threadId}
            tone={main}
            className={size}
            disabled={offline}
          />
        );
      }
      return (
        <HarnessPillButton
          tone={main}
          disabled={offline}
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
            open(gt`Open chat`, "outline", { className: "max-lg:hidden" })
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
          {merge === null ? null : (
            <MergeButton
              {...merge}
              merge={async (shown) => {
                const outcome = await merge.merge(shown);
                if (outcome.ok) acted();
                return outcome;
              }}
              tone={main}
              className={size}
              disabled={offline}
            />
          )}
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
          onClick={() => pickComputer(threadRef.environmentId)}
          className="flex h-6 shrink-0 items-center rounded-full border border-input bg-card px-3 text-xs font-medium text-label-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {gt`See them`}
        </Link>
      );
    case "none":
      return place === "chat" && step.waitsFor?.running === false ? (
        <ChatTakeBack threadRef={threadRef} />
      ) : null;
    default:
      return null;
  }
}
