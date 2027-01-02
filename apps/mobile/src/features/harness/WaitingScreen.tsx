import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { accountInTrouble, replacedEmail } from "@t3tools/client-runtime/harness/accounts";
import type { Computer } from "@t3tools/client-runtime/harness/computers";
import { type ChatAtStep, keyOf } from "@t3tools/client-runtime/harness/next-steps";
import { answerNote, waitingHeading } from "@t3tools/client-runtime/harness/step-copy";
import {
  parkedNotes,
  type Suggestion,
  suggestions,
  type WaitingFilter,
  WAITING_FILTERS,
  type WaitingItem,
  waitingItems,
} from "@t3tools/client-runtime/harness/waiting-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useNowMinuteMs } from "../../lib/clock";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import {
  chatStepsAtom,
  computersAtom,
  connectedAtom,
  connectionAtom,
  harnessCommands,
  harnessQueries,
  newEnvironmentsAtom,
  ownersChatsAtom,
  unreadComputersAtom,
  waitingSourcesAtom,
  workingChatsAtom,
} from "../../state/harness";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useConnectionsReady } from "../../state/workspace";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { ChatStepRow } from "./ChatStepRow";
import { ConnectionLine } from "./ConnectionLine";
import { makeRowSwipes } from "./rowSwipes";
import { StepButtons } from "./StepActions";
import { SuggestionCard } from "./SuggestionCard";
import { useDismissNotice } from "./useDismissNotice";
import { NewComputers } from "./NewComputers";
import { useHeldConnection } from "./useHeldConnection";
import { useRecordVisit } from "./useRecordVisit";
import { useTestsList } from "./useTestsList";
import { WaitingRow } from "./WaitingRow";

/** Everything that waits on the owner, over all computers, and what is at work now. */
export function WaitingScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const workspace = useWorkspaceTabControls();
  const computers = useAtomValue(computersAtom);
  const connectionsReady = useConnectionsReady();
  const hasNew = useAtomValue(newEnvironmentsAtom).length > 0;
  const clearance = Math.max(Math.max(insets.bottom, 18) + 18, workspace?.bottomClearance ?? 0);
  return (
    <View className="flex-1 bg-screen">
      <AppBar embedded title={gt({ context: "screen title, what waits on the user" })`Waiting`} />
      <ScreenContent surface="screen">
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1 bg-screen"
          contentContainerClassName="gap-4 px-5 pt-4"
          contentContainerStyle={{
            // UIKit adds the safe area itself.
            paddingBottom: Platform.OS === "ios" ? clearance - insets.bottom : clearance,
          }}
        >
          <NewComputers />
          {computers.length > 0 ? (
            <Waiting computers={computers} />
          ) : connectionsReady && !hasNew ? (
            <EmptyState
              variant="plain"
              title={gt`No computer yet`}
              detail={gt`Add a computer in Settings first.`}
            />
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function Waiting({ computers }: { readonly computers: ReadonlyArray<Computer> }) {
  const gt = useGT();
  const m = useMessages();
  const [filter, setFilter] = useState<WaitingFilter>("all");
  const [swipes] = useState(makeRowSwipes);
  const { answer, away, notConnected } = useHeldConnection(useAtomValue(connectionAtom));
  const { waiting, aside } = useAtomValue(ownersChatsAtom);
  const sources = useAtomValue(waitingSourcesAtom);
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const working = useAtomValue(workingChatsAtom);
  const unread = useAtomValue(unreadComputersAtom)
    .map(({ name }) => name)
    .join(", ");
  // The accounts are read every half minute, but only for a page that shows.
  const active = use(NativeWorkspaceTabActivityContext)?.active ?? true;

  const items = waitingItems({ sources, waiting, shells }, m);
  const suggested = suggestions(sources, shells, useNowMinuteMs(active));
  const ideas = suggested.filter(({ state }) => state === "open" || state === "ticket");
  const later = suggested.filter(({ state }) => state === "aside");
  const notes = new Map(
    sources.flatMap((source) => [...parkedNotes(source.items, waiting, source.environmentId, m)]),
  );
  const gone = new Set(notConnected.map(({ environmentId }) => environmentId));
  const nameOf = (environmentId: Computer["environmentId"]) =>
    computers.length === 1
      ? null
      : (computers.find((computer) => computer.environmentId === environmentId)?.name ?? null);

  const labels: Record<WaitingFilter, string> = {
    all: gt`All`,
    chats: gt`Chats`,
    suggested: gt`Suggested`,
    bookkeeping: gt`Bookkeeping`,
    setup: gt`Setup`,
  };
  // What a computer did before it went away is not what it does now.
  const atWork = working.filter(({ shell }) => !gone.has(shell.environmentId));
  const counts: Record<WaitingFilter, number> = {
    all: waiting.length + aside.length + atWork.length + ideas.length + later.length + items.length,
    chats: waiting.length + aside.length + atWork.length,
    suggested: ideas.length + later.length,
    bookkeeping: items.filter(({ group }) => group === "bookkeeping").length,
    setup: items.filter(({ group }) => group === "setup").length,
  };
  const chats = (title: string, listed: ReadonlyArray<ChatAtStep>) =>
    listed.length === 0 || (filter !== "all" && filter !== "chats") ? null : (
      <ListSection separated title={title}>
        {listed.map((item) => (
          <ChatStepRow
            key={`${keyOf(item.shell)} ${item.chat.step.kind} ${item.chat.since} ${item.chat.asideUntil}`}
            item={item}
            note={notes.get(keyOf(item.shell))}
            computer={nameOf(item.shell.environmentId)}
            swipes={swipes}
          />
        ))}
      </ListSection>
    );
  const things = (group: WaitingItem["group"]) =>
    counts[group] === 0 || (filter !== "all" && filter !== group) ? null : (
      <ListSection separated title={filter === "all" ? labels[group] : undefined}>
        {items
          .filter((item) => item.group === group)
          .map((item) => (
            <ItemRow key={item.key} item={item} computer={nameOf(item.environmentId)} />
          ))}
      </ListSection>
    );
  const cards = (title: string | undefined, listed: ReadonlyArray<Suggestion>) =>
    listed.length === 0 || (filter !== "all" && filter !== "suggested") ? null : (
      <View className="gap-2">
        {listed.map((suggestion, place) => (
          <ListSection key={suggestion.key} title={place === 0 ? title : undefined}>
            <SuggestionCard suggestion={suggestion} computer={nameOf(suggestion.environmentId)} />
          </ListSection>
        ))}
      </View>
    );
  // Beside the number, as on the widgets: a computer that is off may have more.
  const note = answerNote(answer, waiting.length, answer === "lost" ? [] : away, m);

  return (
    <>
      <View className="gap-1">
        <AppText
          accessibilityRole="header"
          textRole="title"
          className="font-t3-bold text-foreground"
        >
          {waitingHeading(waiting.length, answer, m)}
        </AppText>
        {note === null ? null : (
          <AppText className="text-sm text-foreground-secondary">{note}</AppText>
        )}
      </View>
      {answer === "lost" && notConnected.length > 0 ? (
        <ConnectionLine computers={notConnected} />
      ) : null}
      <SegmentedControl
        options={WAITING_FILTERS.filter(
          (value) => value !== "suggested" || value === filter || counts.suggested > 0,
        ).map((value) => ({ value, label: labels[value] }))}
        selected={filter}
        onSelect={setFilter}
      />
      {chats(gt`Your next step`, waiting)}
      {filter === "all" || filter === "chats" ? <TestsLine /> : null}
      {cards(filter === "all" ? labels.suggested : undefined, ideas)}
      {things("bookkeeping")}
      {things("setup")}
      {chats(gt`Put aside`, aside)}
      {cards(filter === "all" && aside.length > 0 ? undefined : gt`Put aside`, later)}
      {chats(gt`Working now`, atWork)}
      {filter === "all" || counts[filter] > 0 || (filter !== "chats" && unread !== "") ? null : (
        <AppText className="text-sm text-foreground-muted">{gt`Nothing here.`}</AppText>
      )}
      {computers
        .filter(({ environmentId }) => active && filter === "all" && !gone.has(environmentId))
        .map(({ environmentId }) => (
          <AccountLine
            key={environmentId}
            environmentId={environmentId}
            computer={nameOf(environmentId)}
          />
        ))}
      {unread === "" ? null : (
        <AppText className="text-sm text-foreground-muted">
          {gt`Could not read the cards of ${{ computer: unread }}.`}
        </AppText>
      )}
    </>
  );
}

/** One thing that can wait: a proposal, a notice, or a piece of setup, which only the Mac can do. */
function ItemRow({
  item,
  computer,
}: {
  readonly item: WaitingItem;
  readonly computer: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const { environmentId, action } = item;
  const connected = useAtomValue(connectedAtom(environmentId));
  const mayDismiss = useAtomValue(harnessCommands.dismissNotice.permissionAtom(environmentId));
  const registry = use(RegistryContext);
  const { busy, dismiss, error } = useDismissNotice(item, {
    dismiss: useAtomCommand(harnessCommands.dismissNotice, { reportFailure: false }),
    steps: () => registry.get(chatStepsAtom),
    recordVisit: useRecordVisit(),
  });

  const press = () => {
    switch (action.type) {
      case "thread":
        return () => openThread(action.thread);
      case "card":
        return () => navigation.navigate("HarnessCard", { environmentId, cardId: action.card.id });
      default:
        return null;
    }
  };
  const verb = () => {
    switch (action.type) {
      case "card":
        return connected ? action.label : null;
      case "route":
      case "settings":
        return gt`Needs the Mac`;
      default:
        return null;
    }
  };
  return (
    <WaitingRow
      environmentId={environmentId}
      ticket={item.ticket}
      title={item.title}
      detail={item.detail}
      whole={dismiss !== null}
      since={item.since}
      computer={computer}
      verb={verb()}
      onPress={press()}
    >
      {dismiss === null ? null : (
        <View className="px-4 pb-3">
          <StepButtons
            buttons={[
              {
                label: gt`Dismiss`,
                main: false,
                disabled: busy || !connected || !mayDismiss,
                answers: item.key,
                onPress: dismiss,
              },
            ]}
            error={error}
          />
        </View>
      )}
    </WaitingRow>
  );
}

/** The way to all tests; nothing before the first one. */
function TestsLine() {
  const gt = useGT();
  const navigation = useNavigation();
  const { bands, heading } = useTestsList();
  if (bands.length === 0) return null;
  return (
    <ListSection>
      <ListRow
        label={gt`Testing runs`}
        description={
          bands.some(({ group }) => ["halted", "broken", "waits"].includes(group))
            ? heading
            : undefined
        }
        onPress={() => navigation.navigate("HarnessTests")}
      />
    </ListSection>
  );
}

/** The account that stops work soon, or did; nothing while all have room. */
function AccountLine({
  environmentId,
  computer,
}: {
  readonly environmentId: EnvironmentId;
  readonly computer: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const accounts = useEnvironmentQuery(harnessQueries.accounts({ environmentId, input: {} })).data;
  const nowSeconds = Math.floor(useNowMinuteMs() / 1000);
  const trouble = accounts === null ? null : accountInTrouble(accounts.accounts, nowSeconds);
  if (trouble === null) return null;
  const { label } = trouble.account;
  const line = () => {
    switch (trouble.standing) {
      case "near":
        return gt`${{ account: label }} is near its limit`;
      case "dry":
        return gt`${{ account: label }} is out of usage`;
      case "signedOut":
        return replacedEmail(trouble.account) === null
          ? gt`${{ account: label }} is signed out`
          : gt`${{ account: label }} is signed in as somebody else`;
      default:
        return gt`${{ account: label }} needs a new token`;
    }
  };
  return (
    <ListSection>
      <ListRow
        label={line()}
        description={computer ?? undefined}
        onPress={() => navigation.navigate("HarnessAccounts")}
      />
    </ListSection>
  );
}
