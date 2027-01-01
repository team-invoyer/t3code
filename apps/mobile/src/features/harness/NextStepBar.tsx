import { useAtomValue } from "@effect/atom-react";
import { barShowsAside, hasOwnCard } from "@t3tools/client-runtime/harness/next-steps";
import {
  isForOwner,
  isLiveBroken,
  saysNothing,
  stepCopy,
} from "@t3tools/client-runtime/harness/step-copy";
import { liveStepOf } from "@t3tools/client-runtime/harness/test-card";
import { testOfTicket } from "@t3tools/client-runtime/harness/tests";
import { ticketCodeOf } from "@t3tools/client-runtime/harness/ticket-code";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isIndefiniteSnooze, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { useGT, useMessages } from "gt-react-native";
import { ScrollView, useWindowDimensions, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { useQuietThreadShell } from "../../state/entities";
import { chatStepAtom, connectedAtom, testsAtom } from "../../state/harness";
import { statusOfChatAtom } from "../../state/harnessStatus";
import { CardText, useLargeText } from "./CardText";
import { LiveStepNotice } from "./LiveStepNotice";
import { StepActions } from "./StepActions";
import { StoppedCommands } from "./StoppedCommands";
import { useChatTest } from "./TestAskCard";

/** Of the commands of a stopped live step: the conversation and the buttons stay in sight. */
const STOPPED_OF_SCREEN = 0.22;

/** Whether the bar says that the chat is put aside, so that T3's own line need not repeat it. */
export const useBarShowsAside = (threadRef: ScopedThreadRef): boolean =>
  useAtomValue(chatStepAtom(threadKey(threadRef)), barShowsAside);

/** Whether a live step that stopped has its bar here, also beside a question about something else. */
export const useBarShowsStop = (threadRef: ScopedThreadRef): boolean =>
  useAtomValue(
    chatStepAtom(threadKey(threadRef)),
    (chat) => chat?.step.liveStopped !== undefined && !hasOwnCard(chat.step),
  );

function AsideLabel(props: { readonly until: string }) {
  const gt = useGT();
  const m = useMessages();
  const now = useNowMinuteMs();
  return (
    <AppText className="text-sm font-t3-medium text-foreground-secondary">
      {isIndefiniteSnooze(props.until) || Date.parse(props.until) <= now
        ? gt`Put aside`
        : gt`Put aside, ${{ remaining: snoozeWakeLabel(props.until, { now: new Date(now).toISOString() }, m) }} left`}
    </AppText>
  );
}

/** A test whose live step on another computer waits or stopped. Null without one. */
function useLiveStepOfChat(threadRef: ScopedThreadRef) {
  const m = useMessages();
  const shell = useQuietThreadShell(threadRef);
  const code = shell === null ? null : ticketCodeOf(shell);
  const test = useAtomValue(testsAtom, ({ tests }) =>
    code === null ? undefined : testOfTicket(tests, threadRef.environmentId, code)?.test,
  );
  const state = test?.liveStep?.state;
  const step =
    test !== undefined && (state === "waiting" || state === "stopped") ? liveStepOf(test, m) : null;
  return test === undefined || step === null ? null : { test, step };
}

/** Whether the quiet bar has a second line: what works and comes next, or what the title leaves out. */
const saysMore = (step: HarnessNextStep): boolean =>
  step.kind === "working" ||
  step.kind === "units" ||
  (step.kind === "none" && (step.commandsWait === true || step.waitsFor?.on === false));

/** What comes next in this chat, above its message box: amber when it is the owner's. */
export function NextStepBar({
  threadRef,
  inCard = false,
}: {
  readonly threadRef: ScopedThreadRef;
  /** On top of the question's card, which scrolls as a whole and says itself what it asks. */
  readonly inCard?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const chat = useAtomValue(chatStepAtom(threadKey(threadRef)));
  const asksHere = useQuietThreadShell(threadRef)?.hasPendingApprovals === true;
  const live = useLiveStepOfChat(threadRef);
  const connected = useAtomValue(connectedAtom(threadRef.environmentId));
  const listsSubSessions = useAtomValue(
    statusOfChatAtom(threadRef),
    (list) => (list?.rows.length ?? 0) > 0,
  );
  const showsTest = useChatTest(threadRef) !== null;
  const large = useLargeText();
  const { height } = useWindowDimensions();
  if (chat === null || hasOwnCard(chat.step)) return null;
  // Asked in its ticket's chat, but the owner opened the sub-session, which has the card as well.
  if (chat.asksIn !== undefined && asksHere) return null;
  const { step, asideUntil, since } = chat;
  const copy = stepCopy(step, m);
  // Said already by the chat itself, by the list of its sub-sessions, or by its test's card.
  const repeats =
    (step.kind === "working" && copy.detail === null) ||
    (step.kind === "units" && listsSubSessions && step.plan?.next === undefined) ||
    (step.kind === "none" && step.waitsForChecks !== undefined && showsTest) ||
    saysNothing(step);
  // Another chat, or a new step, starts with fresh buttons.
  const actions = (
    <StepActions
      key={`${threadKey(threadRef)} ${step.kind} ${since} ${asideUntil}`}
      threadRef={threadRef}
      chat={chat}
    />
  );
  if (step.liveStopped !== undefined) {
    const { command, computer } = step.liveStopped;
    const detail = inCard ? gt`On ${{ computer }}` : copy.detail;
    return (
      <View
        className={cn(
          "gap-3 rounded-2xl border border-danger-border bg-danger px-3.5 py-3",
          !inCard && "mx-3 mb-2",
        )}
      >
        <CardText className="gap-0.5" shareOfScreen={inCard ? 1 : undefined}>
          <AppText className="text-base font-t3-bold text-danger-foreground">{copy.title}</AppText>
          {detail === null ? null : (
            <AppText className="text-sm text-danger-foreground">{detail}</AppText>
          )}
        </CardText>
        <ScrollView
          className="grow-0"
          style={{ maxHeight: height * STOPPED_OF_SCREEN }}
          nestedScrollEnabled
          persistentScrollbar
        >
          <StoppedCommands
            {...(live?.test.liveStep?.stoppedAt ?? {
              command,
              ran: [],
            })}
          />
        </ScrollView>
        {live?.test.liveStep?.state === "stopped" ? (
          <LiveStepNotice
            key={`${live.test.ticket} ${live.test.run}`}
            environmentId={threadRef.environmentId}
            connected={connected}
            test={live.test}
            // Both stand above, where they scroll.
            step={{ ...live.step, stoppedAt: undefined }}
            isTitled
          />
        ) : (
          actions
        )}
      </View>
    );
  }
  if (isForOwner(step) && asideUntil === null) {
    const detail =
      step.kind === "request" && step.request === "settings"
        ? [step.from === undefined ? null : copy.detail, gt`Needs the Mac`]
            .filter(Boolean)
            .join(" · ")
        : copy.detail;
    const broken = isLiveBroken(step);
    return (
      <View
        className={cn(
          "mx-3 mb-2 gap-3 rounded-2xl border px-3.5 py-3",
          // A title alone leaves room for the buttons beside it.
          detail === null && !large && "flex-row flex-wrap items-center",
          broken ? "border-danger-border bg-danger" : "border-warning-border bg-warning",
        )}
      >
        <CardText className={cn("gap-0.5", detail === null && !large && "min-w-0 grow")}>
          <AppText
            accessibilityLabel={`${gt`Your next step`}: ${copy.title}`}
            numberOfLines={3}
            className={cn(
              "text-base font-t3-bold",
              broken ? "text-danger-foreground" : "text-foreground",
            )}
          >
            {copy.title}
          </AppText>
          {detail === null ? null : (
            // What failed is read whole: nothing else on this page says it.
            <AppText
              numberOfLines={broken ? undefined : 2}
              className={cn(
                "text-sm",
                broken ? "text-danger-foreground" : "text-foreground-secondary",
              )}
            >
              {detail}
            </AppText>
          )}
        </CardText>
        {actions}
      </View>
    );
  }
  if (step.kind === "none" && step.waitsFor?.running === false && live && asideUntil === null) {
    return (
      <View className="mx-3 mb-2 rounded-2xl bg-subtle px-2.5 py-1.5">
        <LiveStepNotice
          key={`${live.test.ticket} ${live.test.run}`}
          environmentId={threadRef.environmentId}
          connected={connected}
          test={live.test}
          // Merged already, it says that first.
          step={
            step.waitsFor.commands === true
              ? { ...live.step, title: copy.title, detail: copy.detail }
              : live.step
          }
        />
      </View>
    );
  }
  if (asideUntil === null && repeats) return null;
  return (
    <View className="mx-3 mb-2 flex-row items-center gap-3 rounded-2xl bg-subtle px-3.5 py-2">
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          {asideUntil === null ? null : <AsideLabel until={asideUntil} />}
          <AppText numberOfLines={1} className="min-w-0 shrink text-sm text-foreground">
            {copy.title}
          </AppText>
        </View>
        {copy.detail !== null && saysMore(step) ? (
          <AppText
            // Why nothing went live is read whole.
            numberOfLines={
              step.kind === "units" || (step.kind === "working" && !step.why) ? 2 : undefined
            }
            className="text-sm text-foreground-secondary"
          >
            {copy.detail}
          </AppText>
        ) : null}
      </View>
      {actions}
    </View>
  );
}
