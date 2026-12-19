import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { useState } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadActions } from "~/hooks/useThreadActions";
import { useQuietThreadShells } from "~/state/entities";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { MOCK_READY_TO_ARCHIVE, MOCK_SESSION_ACCOUNTS } from "./harnessSessionsMock";
import { buildSessionGroups } from "./sessionsModel";
import { SessionsView } from "./SessionsView";

export function SessionsPage() {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const { archiveThread } = useThreadActions();
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const [ready, setReady] = useState(MOCK_READY_TO_ARCHIVE);
  const { accounts, placements } = MOCK_SESSION_ACCOUNTS;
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
          <SessionsView
            groups={groups}
            ready={ready}
            now={now}
            onArchive={async (threads) => {
              const archived = new Set<string>();
              for (const thread of threads) {
                if ((await archiveThread(thread))._tag === "Success")
                  archived.add(scopedThreadKey(thread));
              }
              setReady((list) =>
                list
                  .map((entry) => ({
                    ...entry,
                    threads: entry.threads.filter((ref) => !archived.has(scopedThreadKey(ref))),
                  }))
                  .filter((entry) => entry.threads.length > 0),
              );
            }}
          />
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
