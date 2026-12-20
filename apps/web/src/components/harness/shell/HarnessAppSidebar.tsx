import { useAtomValue } from "@effect/atom-react";
import {
  resolveThreadListStatus,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";

import { isElectron } from "~/env";
import { isMacPlatform } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { hasMcpFailuresAtom } from "~/state/presentation";

import { useHarnessConnectionProblem } from "../waiting/harnessWaitingData";
import { HarnessSidebar } from "./HarnessSidebar";

/** The sidebar with the counts the app already knows; the rest wait for their screens' data. */
export function HarnessAppSidebar() {
  const shells = useQuietThreadShells();
  const connectionProblem = useHarnessConnectionProblem();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  let waiting = 0;
  let sessions = 0;
  for (const shell of shells) {
    if (resolveThreadRequest(shell) !== null) waiting += 1;
    if (resolveThreadListStatus(shell) === "working") sessions += 1;
  }
  return (
    <HarnessSidebar
      badges={{ waiting, sessions }}
      dots={hasMcpFailures ? { settings: "warning" } : {}}
      {...(connectionProblem === undefined ? {} : { status: { connectionProblem } })}
      titlebarInset={isElectron && isMacPlatform(navigator.platform)}
    />
  );
}
