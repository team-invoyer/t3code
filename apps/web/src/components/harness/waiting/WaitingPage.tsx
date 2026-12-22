import { useGT } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { useOwnersChats } from "../steps/nextSteps";
import { useHarnessWaitingServerData } from "./harnessWaitingData";
import { useWaitingItems } from "./waitingSources";
import { WaitingView } from "./WaitingView";

export function WaitingPage() {
  const gt = useGT();
  const server = useHarnessWaitingServerData();
  const { waiting, aside } = useOwnersChats();
  const items = useWaitingItems(server, waiting, usePrimaryEnvironmentId());
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={gt`Waiting on you`} subtitle={gt`every chat with its next step`} />
        <HarnessContentCard>
          <WaitingView
            chats={waiting}
            aside={aside}
            items={items}
            settings={server.settings}
            now={now}
            onCardAction={server.actOnCard}
            onApproveSettings={server.approveSettings}
            onDismissNotice={server.dismissNotice}
          />
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
