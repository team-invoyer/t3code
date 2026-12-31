import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { isRefused, lastAnswer, unreadComputers } from "@t3tools/client-runtime/harness/computers";
import { nextMorning } from "@t3tools/client-runtime/harness/step-reply";
import { chatsToVisit } from "@t3tools/client-runtime/harness/visit-of";
import type { WaitingSource } from "@t3tools/client-runtime/harness/waiting-items";
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_WAITING_WS_METHODS,
  type HarnessCardAction,
  type HarnessOwnerCard,
  type HarnessSettingsCard,
} from "@t3tools/contracts/harnessWaiting";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useContext } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../../ui/toast";
import { computersAtom } from "../computers";
import { chatStepsAtom } from "../steps/nextSteps";
import { useRecordVisit } from "../useRecordVisit";

/** Changes when a session of the environment fails, as one held by unapproved settings does. */
const failedSessionsSignal = (environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(environmentThreadShells.quietThreadShellsAtom)
      .flatMap((shell) =>
        shell.environmentId === environmentId && shell.runtime?.status === "failed"
          ? [`${shell.id}:${shell.latestRun?.runId ?? ""}`]
          : [],
      )
      .toSorted()
      .join(),
  ).pipe(Atom.withLabel("environment-data:harness-waiting:failed-sessions-signal"));

export const settingsCardsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:settings-cards",
  tag: HARNESS_WAITING_WS_METHODS.settingsCards,
  staleTimeMs: 15_000,
  refreshTrigger: ({ environmentId }) => failedSessionsSignal(environmentId),
});

const itemsRevision = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("environment-data:harness-waiting:items-revision"),
);

/** Changes when a chat starts or ends a turn, which can end what its notice said. */
const workingChatsSignal = Atom.make((get) =>
  [...get(chatStepsAtom)]
    .flatMap(([key, chat]) => (chat.step.kind === "working" ? [key] : []))
    .toSorted()
    .join(),
).pipe(Atom.withLabel("environment-data:harness-waiting:working-chats-signal"));

const noticesChanged = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:items-changed",
  tag: HARNESS_WAITING_WS_METHODS.itemsChanged,
});

/** Everything agents propose there, with the sessions they suggest. */
const cardsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:cards",
  tag: HARNESS_WAITING_WS_METHODS.cards,
  staleTimeMs: 15_000,
  refreshTrigger: ({ environmentId }) => noticesChanged({ environmentId, input: {} }),
});
export const cardsOf = (environmentId: EnvironmentId) =>
  cardsQuery({ environmentId, input: { withSuggestions: true } });

const itemsSignal = (environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const changedAt = AsyncResult.value(get(noticesChanged({ environmentId, input: {} })));
    return `${get(itemsRevision)} ${Option.getOrElse(changedAt, () => 0)} ${get(workingChatsSignal)}`;
  }).pipe(Atom.withLabel("environment-data:harness-waiting:items-signal"));

export const itemsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:items",
  tag: HARNESS_WAITING_WS_METHODS.items,
  staleTimeMs: 15_000,
  refreshTrigger: ({ environmentId }) => itemsSignal(environmentId),
});

/** Fetches every Waiting items list again, e.g. once the Invoyer token changed. */
export function refreshWaitingItems(): void {
  appAtomRegistry.update(itemsRevision, (revision) => revision + 1);
}

export const actOnCardCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:act-on-card",
  tag: HARNESS_WAITING_WS_METHODS.actOnCard,
});

export const approveSettingsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:approve-settings",
  tag: HARNESS_WAITING_WS_METHODS.approveSettings,
});

export const dismissNoticeCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:dismiss-notice",
  tag: HARNESS_WAITING_WS_METHODS.dismissNotice,
});

/** The dialog closes either way, so without this a refusal looks like it worked. */
function showRefusal(result: AtomCommandResult<unknown, unknown>): void {
  if (result._tag === "Success") return;
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title: error instanceof Error ? error.message : String(error),
  });
}

export const told = <A>(
  result: AsyncResult.AsyncResult<ReadonlyArray<A>, unknown>,
): ReadonlyArray<A> => Option.getOrElse(lastAnswer(result), () => []);

const answersOf = (get: Atom.AtomContext, environmentId: EnvironmentId) => [
  get(cardsOf(environmentId)),
  get(settingsCardsQuery({ environmentId, input: {} })),
  get(itemsQuery({ environmentId, input: {} })),
];

/** Whether this device may no longer read one of the lists there: what is open of them goes too. */
export const cardsRefusedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => answersOf(get, environmentId).some(isRefused)).pipe(
    Atom.withLabel(`environment-data:harness-waiting:refused:${environmentId}`),
  ),
);

/** Owner cards, settings cards and the board, notice and connection items of each computer. */
const waitingSourcesAtom = Atom.make((get): ReadonlyArray<WaitingSource> => {
  const computers = get(computersAtom);
  const primary = get(primaryEnvironmentIdAtom);
  const asked =
    computers.length > 1
      ? computers.filter(({ connected }) => connected)
      : primary === null
        ? []
        : // One computer has no name to show.
          [{ environmentId: primary, name: "" }];
  return asked.map(({ environmentId, name }) => ({
    environmentId,
    computer: name,
    cards: told(get(cardsOf(environmentId))),
    settings: told(get(settingsCardsQuery({ environmentId, input: {} }))),
    items: told(get(itemsQuery({ environmentId, input: {} }))),
  }));
}).pipe(Atom.withLabel("environment-data:harness-waiting:sources"));

export const useWaitingSources = () => useAtomValue(waitingSourcesAtom);

/** The names of the computers that are there and still can't tell one of the lists above. */
const unreadAtom = Atom.make((get) =>
  unreadComputers(get(computersAtom), (environmentId) => answersOf(get, environmentId))
    .map(({ name }) => name)
    .join(", "),
).pipe(Atom.withLabel("environment-data:harness-waiting:unread"));

export const useUnreadComputers = () => useAtomValue(unreadAtom);

/** What the owner's clicks do, each on the computer that holds the thing. */
export function useWaitingWrites() {
  const registry = useContext(RegistryContext);
  const recordVisit = useRecordVisit();
  const chatsOf = (environmentId: EnvironmentId, threadIds: ReadonlyArray<string>) =>
    chatsToVisit(registry.get(chatStepsAtom), environmentId, threadIds);
  const actOnCard = useAtomCommand(actOnCardCommand);
  const approveSettings = useAtomCommand(approveSettingsCommand);
  const dismissNotice = useAtomCommand(dismissNoticeCommand);
  return {
    actOnCard: async (
      environmentId: EnvironmentId,
      card: HarnessOwnerCard,
      action: HarnessCardAction,
      /** The owner has the whole brief before them. */
      seenBrief = false,
    ) => {
      const result = await actOnCard({
        environmentId,
        input: {
          id: card.id,
          action,
          seen: card.seen,
          ...(action === "later" ? { until: nextMorning(new Date()) } : {}),
          ...(seenBrief ? { seenBrief } : {}),
        },
      });
      registry.refresh(cardsOf(environmentId));
      showRefusal(result);
      if (result._tag === "Success" && result.value?.outcome === "not_confirmed") {
        toastManager.add({ type: "warning", title: result.value.message });
      }
    },
    approveSettings: async (environmentId: EnvironmentId, card: HarnessSettingsCard) => {
      const chats = chatsOf(environmentId, card.threadIds);
      const result = await approveSettings({
        environmentId,
        input: { folder: card.folder, seen: card.seen },
      });
      registry.refresh(settingsCardsQuery({ environmentId, input: {} }));
      showRefusal(result);
      if (result._tag === "Success" && result.value === "done") chats.forEach(recordVisit);
    },
    dismissNotice: async (environmentId: EnvironmentId, id: string) => {
      const listed = told(registry.get(itemsQuery({ environmentId, input: {} })));
      const chats = chatsOf(
        environmentId,
        listed.flatMap((item) =>
          item.kind === "notice" && item.id === id && item.threadId !== null ? [item.threadId] : [],
        ),
      );
      const result = await dismissNotice({ environmentId, input: { id } });
      registry.refresh(itemsQuery({ environmentId, input: {} }));
      showRefusal(result);
      if (result._tag === "Success") chats.forEach(recordVisit);
    },
  };
}

/** The sidebar's problem line: a broken Invoyer or Chrome connection, from the same items. */
export function useHarnessConnectionProblem(): string | undefined {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const items = useEnvironmentQuery(
    environmentId === null ? null : itemsQuery({ environmentId, input: {} }),
  );
  const kinds = new Set((items.data ?? []).map((item) => item.kind));
  if (kinds.has("invoyerDisconnected")) return gt`Invoyer is not connected`;
  if (kinds.has("chromeDisconnected")) return gt`Chrome not connected`;
  return undefined;
}
