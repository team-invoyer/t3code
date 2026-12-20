import { useGT } from "gt-react";
import { useState } from "react";

import { SidebarInset } from "~/components/ui/sidebar";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import type { CouncilDecision } from "./councilModel";
import { CouncilView } from "./CouncilView";
import { MOCK_COUNCIL_REVIEW } from "./harnessCouncilMock";

export function CouncilPage() {
  const gt = useGT();
  const review = MOCK_COUNCIL_REVIEW;
  const [decisions, setDecisions] = useState<Record<string, CouncilDecision>>({});
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={gt`Council`} subtitle={`${review.ticket} · ${review.title}`} />
        <HarnessContentCard className="overflow-hidden p-0">
          <CouncilView
            review={review}
            decisions={decisions}
            onDecide={(id, decision) => setDecisions((current) => ({ ...current, [id]: decision }))}
          />
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
