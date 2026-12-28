import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcQueryAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { HARNESS_SESSIONS_WS_METHODS } from "@t3tools/contracts/harnessSessions";
import { part, plural, useGT, useMessages } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadActions } from "~/hooks/useThreadActions";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useQuietThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { buildSessionGroups, keptReasons, readyToArchiveRows } from "./sessionsModel";
import { SessionsView } from "./SessionsView";

const sessionAccountsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-sessions:accounts",
  tag: HARNESS_SESSIONS_WS_METHODS.accounts,
  refreshIntervalMs: 30_000,
});

const readyToArchiveQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-sessions:ready-to-archive",
  tag: HARNESS_SESSIONS_WS_METHODS.readyToArchive,
  staleTimeMs: 15_000,
});

export function SessionsPage() {
  const gt = useGT();
  const m = useMessages();
  const shells = useQuietThreadShells();
  const { archiveThread } = useThreadActions();
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const environmentId = usePrimaryEnvironmentId();
  const router = useEnvironmentQuery(
    environmentId === null ? null : sessionAccountsQuery({ environmentId, input: {} }),
  );
  const readyQuery = useEnvironmentQuery(
    environmentId === null ? null : readyToArchiveQuery({ environmentId, input: {} }),
  );
  const readyUnits = readyQuery.data ?? [];
  const ready = environmentId === null ? [] : readyToArchiveRows(readyUnits, environmentId);
  const archive = async (threads: ReadonlyArray<ScopedThreadRef>) => {
    const kept = new Map<string, string>();
    for (const thread of threads) {
      const result = await archiveThread(thread);
      if (result._tag === "Success") continue;
      const error = squashAtomCommandFailure(result);
      kept.set(thread.threadId, thrownErrorMessage(error, m) ?? gt`An error occurred.`);
    }
    readyQuery.refresh();
    if (kept.size === 0) return;
    const count = kept.size;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`${plural({ count }, { one: part`${{ count }} of ${{ all: threads.length }} sessions was not archived`, other: part`${{ count }} of ${{ all: threads.length }} sessions were not archived` })}`,
        description: keptReasons(readyUnits, kept),
        data: { fullDescription: true },
      }),
    );
  };
  const accounts = router.data?.accounts ?? [];
  const placements = router.data?.placements ?? [];
  const groups = buildSessionGroups(shells, accounts, placements);
  const live = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const readyCount = ready.reduce((sum, entry) => sum + entry.threads.length, 0);
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar
          title={gt`Sessions`}
          subtitle={gt`${{ live }} live on ${{ accounts: groups.length }} accounts · ${{ ready: readyCount }} ready to archive`}
        />
        <HarnessContentCard>
          <SessionsView groups={groups} ready={ready} now={now} onArchive={archive} />
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
