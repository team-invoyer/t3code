import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcQueryAtomFamily,
  selectEnvironmentQueryData,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_SESSIONS_WS_METHODS,
  type HarnessReadyToArchive,
} from "@t3tools/contracts/harnessSessions";
import * as Atom from "effect/reactivity/Atom";
import { part, plural, useGT, useMessages } from "gt-react";
import { use } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useThreadActions } from "~/hooks/useThreadActions";
import { connectionAtomRuntime } from "~/connection/runtime";

import { computersAtom } from "../computers";
import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { ticketStatusesAtom } from "../status/statusData";
import { useAwayComputers, useStepsAnswer } from "../steps/nextSteps";
import { type ComputerSessions, keptReasons, sessionsOverview } from "./sessionsModel";
import { SessionsView } from "./SessionsView";

export const sessionAccountsQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-sessions:accounts",
  tag: HARNESS_SESSIONS_WS_METHODS.accounts,
  refreshIntervalMs: 30_000,
});

export const readyToArchiveQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:harness-sessions:ready-to-archive",
  tag: HARNESS_SESSIONS_WS_METHODS.readyToArchive,
  staleTimeMs: 15_000,
});

const NOTHING_READY: ReadonlyArray<HarnessReadyToArchive> = [];

/** Every computer's accounts and merged sub-sessions. One that is lost archives nothing. */
const computerSessionsAtom = Atom.make(
  (get): ReadonlyMap<EnvironmentId, ComputerSessions> =>
    new Map(
      get(computersAtom).map(({ environmentId, connected }) => {
        const target = { environmentId, input: {} };
        return [
          environmentId,
          {
            accounts: selectEnvironmentQueryData(get(sessionAccountsQuery(target))),
            ready:
              (connected ? selectEnvironmentQueryData(get(readyToArchiveQuery(target))) : null) ??
              NOTHING_READY,
          },
        ];
      }),
    ),
).pipe(Atom.withLabel("environment-data:harness-sessions:computers"));

export function SessionsPage() {
  const gt = useGT();
  const m = useMessages();
  const registry = use(RegistryContext);
  const lists = useAtomValue(ticketStatusesAtom);
  const computers = useAtomValue(computersAtom);
  const told = useAtomValue(computerSessionsAtom);
  const answer = useStepsAnswer();
  const away = useAwayComputers();
  const { archiveThread } = useThreadActions();
  const overview = sessionsOverview(
    lists,
    (environmentId) => told.get(environmentId),
    computers.map(({ environmentId }) => environmentId),
  );

  const archive = async (environmentId: EnvironmentId, ready: HarnessReadyToArchive) => {
    const kept = new Map<string, string>();
    for (const threadId of ready.threadIds) {
      const result = await archiveThread(scopeThreadRef(environmentId, threadId as ThreadId));
      if (result._tag === "Success") continue;
      const error = squashAtomCommandFailure(result);
      kept.set(threadId, thrownErrorMessage(error, m) ?? gt`An error occurred.`);
    }
    registry.refresh(readyToArchiveQuery({ environmentId, input: {} }));
    if (kept.size === 0) return;
    const count = kept.size;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`${plural({ count }, { one: part`${{ count }} of ${{ all: ready.threadIds.length }} sessions was not archived`, other: part`${{ count }} of ${{ all: ready.threadIds.length }} sessions were not archived` })}`,
        description: keptReasons(ready, kept),
        data: { fullDescription: true },
      }),
    );
  };

  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={gt`Sessions`} />
        <HarnessContentCard className="gap-6.5">
          <SessionsView overview={overview} answer={answer} away={away} onArchive={archive} />
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
