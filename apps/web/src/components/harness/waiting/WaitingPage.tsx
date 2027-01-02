import { parkedNotes, suggestions } from "@t3tools/client-runtime/harness/waiting-items";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useQuietThreadShells } from "~/state/entities";

import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { useAwayComputers, useOwnersChats, useStepsAnswer } from "../steps/nextSteps";
import { useUnreadComputers, useWaitingSources, useWaitingWrites } from "./harnessWaitingData";
import { useWaitingItems } from "./waitingSources";
import { WaitingView } from "./WaitingView";

const NOTHING = { items: [], cards: [], settings: [] };

/** The rows of this page always say their computer; without one there is nothing to write to. */
const on =
  <A extends ReadonlyArray<unknown>>(
    write: (environmentId: EnvironmentId, ...args: A) => Promise<void>,
  ) =>
  (environmentId: EnvironmentId | undefined, ...args: A) =>
    environmentId === undefined ? Promise.resolve() : write(environmentId, ...args);

export function WaitingPage() {
  const gt = useGT();
  const m = useMessages();
  const sources = useWaitingSources();
  const writes = useWaitingWrites();
  const answer = useStepsAnswer();
  const away = useAwayComputers();
  const unread = useUnreadComputers();
  const { waiting, aside } = useOwnersChats();
  const [first, ...others] = sources;
  const items = useWaitingItems(first ?? NOTHING, waiting, first?.environmentId ?? null, others);
  // The minute store holds a UTC ISO string cut to minutes.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const shells = useQuietThreadShells();
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar title={gt`Waiting on you`} />
        <HarnessContentCard>
          <WaitingView
            answer={answer}
            away={away}
            unread={unread}
            chats={waiting}
            notes={
              new Map(
                sources.flatMap((source) => [
                  ...parkedNotes(source.items, waiting, source.environmentId, m),
                ]),
              )
            }
            aside={aside}
            items={items}
            suggested={suggestions(sources, shells, now)}
            settings={sources.flatMap(({ environmentId, settings }) =>
              settings.map((card) => ({ ...card, environmentId })),
            )}
            now={now}
            onCardAction={(card, action, environmentId, seenBrief) =>
              on(writes.actOnCard)(environmentId, card, action, seenBrief)
            }
            onApproveSettings={(card, environmentId) =>
              on(writes.approveSettings)(environmentId, card)
            }
            onDismissNotice={(id, environmentId) => on(writes.dismissNotice)(environmentId, id)}
          />
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
