import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { HARNESS_WAITING_WS_METHODS } from "@t3tools/contracts/harnessWaiting";
import { useGT } from "gt-react";
import { useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../../ui/toast";
import { mockWaitingItems, type HarnessWaitingServerData } from "./harnessWaitingMock";

const cardsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:cards",
  tag: HARNESS_WAITING_WS_METHODS.cards,
  staleTimeMs: 15_000,
});

const settingsCardsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:settings-cards",
  tag: HARNESS_WAITING_WS_METHODS.settingsCards,
  staleTimeMs: 15_000,
});

const actOnCardCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:act-on-card",
  tag: HARNESS_WAITING_WS_METHODS.actOnCard,
});

const approveSettingsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness-waiting:approve-settings",
  tag: HARNESS_WAITING_WS_METHODS.approveSettings,
});

/** Owner and settings cards from the server; items without a server source stay mocked. */
export function useHarnessWaitingServerData(): HarnessWaitingServerData {
  const gt = useGT();
  const [now] = useState(() => Date.now());
  const environmentId = usePrimaryEnvironmentId();
  const cards = useEnvironmentQuery(
    environmentId === null ? null : cardsQuery({ environmentId, input: {} }),
  );
  const settings = useEnvironmentQuery(
    environmentId === null ? null : settingsCardsQuery({ environmentId, input: {} }),
  );
  const actOnCard = useAtomCommand(actOnCardCommand);
  const approveSettings = useAtomCommand(approveSettingsCommand);
  return {
    cards: cards.data ?? [],
    settings: settings.data ?? [],
    items: mockWaitingItems(now, gt),
    actOnCard: async (id, action) => {
      if (environmentId === null) return;
      const result = await actOnCard({ environmentId, input: { id, action } });
      cards.refresh();
      if (result._tag === "Success" && result.value?.outcome === "not_confirmed") {
        toastManager.add({ type: "warning", title: result.value.message });
      }
    },
    approveSettings: async (card) => {
      if (environmentId === null) return;
      await approveSettings({ environmentId, input: { folder: card.folder, seen: card.seen } });
      settings.refresh();
    },
  };
}
