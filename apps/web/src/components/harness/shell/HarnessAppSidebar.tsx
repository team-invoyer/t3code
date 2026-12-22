import { useAtomValue } from "@effect/atom-react";

import { isElectron } from "~/env";
import { isMacPlatform } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { hasMcpFailuresAtom } from "~/state/presentation";

import { useHarnessConnectionProblem, useSettingsHolds } from "../waiting/harnessWaitingData";
import { HarnessSidebar } from "./HarnessSidebar";
import { ownerRequests, ownListStatus, sidebarSessions } from "./sidebarSessions";

/** The sidebar with the counts the app already knows; the rest wait for their screens' data. */
export function HarnessAppSidebar() {
  const shells = useQuietThreadShells();
  const connectionProblem = useHarnessConnectionProblem();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const waiting = ownerRequests(shells).size + useSettingsHolds().length;
  const working = shells.filter((shell) => ownListStatus(shell) === "working").length;
  return (
    <HarnessSidebar
      badges={{ waiting, sessions: working }}
      sessions={sidebarSessions(shells)}
      dots={hasMcpFailures ? { settings: "warning" } : {}}
      {...(connectionProblem === undefined ? {} : { status: { connectionProblem } })}
      titlebarInset={isElectron && isMacPlatform(navigator.platform)}
    />
  );
}
