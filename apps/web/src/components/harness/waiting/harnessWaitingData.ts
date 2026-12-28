import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_WAITING_WS_METHODS } from "@t3tools/contracts/harnessWaiting";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../../ui/toast";
import { chatStepsAtom } from "../steps/nextSteps";
import type { HarnessWaitingServerData } from "./waitingModel";

const cardsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:cards",
  tag: HARNESS_WAITING_WS_METHODS.cards,
  staleTimeMs: 15_000,
});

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

const settingsCardsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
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

const itemsSignal = (environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const changedAt = AsyncResult.value(get(noticesChanged({ environmentId, input: {} })));
    return `${get(itemsRevision)} ${Option.getOrElse(changedAt, () => 0)} ${get(workingChatsSignal)}`;
  }).pipe(Atom.withLabel("environment-data:harness-waiting:items-signal"));

const itemsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:items",
  tag: HARNESS_WAITING_WS_METHODS.items,
  staleTimeMs: 15_000,
  refreshTrigger: ({ environmentId }) => itemsSignal(environmentId),
});

/** Fetches every Waiting items list again, e.g. once the Invoyer token changed. */
export function refreshWaitingItems(): void {
  appAtomRegistry.update(itemsRevision, (revision) => revision + 1);
}

const actOnCardCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:act-on-card",
  tag: HARNESS_WAITING_WS_METHODS.actOnCard,
});

const approveSettingsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:approve-settings",
  tag: HARNESS_WAITING_WS_METHODS.approveSettings,
});

const dismissNoticeCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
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

/** Owner cards, settings cards and the board, notice and connection items. */
export function useHarnessWaitingServerData(): HarnessWaitingServerData {
  const environmentId = usePrimaryEnvironmentId();
  const cards = useEnvironmentQuery(
    environmentId === null ? null : cardsQuery({ environmentId, input: {} }),
  );
  const settings = useEnvironmentQuery(
    environmentId === null ? null : settingsCardsQuery({ environmentId, input: {} }),
  );
  const items = useEnvironmentQuery(
    environmentId === null ? null : itemsQuery({ environmentId, input: {} }),
  );
  const actOnCard = useAtomCommand(actOnCardCommand);
  const approveSettings = useAtomCommand(approveSettingsCommand);
  const dismissNotice = useAtomCommand(dismissNoticeCommand);
  return {
    cards: cards.data ?? [],
    settings: settings.data ?? [],
    items: items.data ?? [],
    actOnCard: async (card, action) => {
      if (environmentId === null) return;
      const result = await actOnCard({
        environmentId,
        input: { id: card.id, action, seen: card.seen },
      });
      cards.refresh();
      showRefusal(result);
      if (result._tag === "Success" && result.value?.outcome === "not_confirmed") {
        toastManager.add({ type: "warning", title: result.value.message });
      }
    },
    approveSettings: async (card) => {
      if (environmentId === null) return;
      const result = await approveSettings({
        environmentId,
        input: { folder: card.folder, seen: card.seen },
      });
      settings.refresh();
      showRefusal(result);
    },
    dismissNotice: async (id) => {
      if (environmentId === null) return;
      const result = await dismissNotice({ environmentId, input: { id } });
      items.refresh();
      showRefusal(result);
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
