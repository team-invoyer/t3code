import { useGT } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { MOCK_SMOKE_RUNS } from "./harnessSmokeRunsMock";
import { SmokeRunsView } from "./SmokeRunsView";

export function SmokeRunsPage() {
  const gt = useGT();
  const runs = MOCK_SMOKE_RUNS;
  const running = runs.filter((run) => run.state === "waitsOnYou").length;
  const signOff = runs.filter((run) => run.state === "needsProdPass").length;
  const unfinished = runs.filter(
    (run) => run.state === "staleTree" || run.state === "blocked",
  ).length;
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar
          title={gt`Testing runs`}
          subtitle={gt`${{ running }} running · ${{ signOff }} waits for sign-off · ${{ unfinished }} left unfinished`}
        />
        <HarnessContentCard>
          <SmokeRunsView runs={runs} />
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
