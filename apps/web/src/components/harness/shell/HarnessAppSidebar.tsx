import { ownersChats } from "@t3tools/client-runtime/harness/next-steps";
import { ownListStatus, sidebarSessions } from "@t3tools/client-runtime/harness/ticket-groups";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { isElectron } from "~/env";
import { isMacPlatform } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { hasMcpFailuresAtom } from "~/state/presentation";

import { useChatSteps, useStepsAnswer } from "../steps/nextSteps";
import { useHarnessConnectionProblem } from "../waiting/harnessWaitingData";
import { HarnessSidebar } from "./HarnessSidebar";

/** The sidebar with the counts the app already knows; the rest wait for their screens' data. */
export function HarnessAppSidebar() {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const steps = useChatSteps();
  const answer = useStepsAnswer();
  const setupProblem = useHarnessConnectionProblem();
  // Without the server's answer a missing count would read as nothing waiting.
  const connectionProblem =
    answer === "lost"
      ? gt`Connection lost`
      : answer === "silent"
        ? gt`No answer about your chats`
        : setupProblem;
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const waiting = ownersChats(shells, steps).waiting.length;
  const working = shells.filter((shell) => ownListStatus(shell) === "working").length;
  return (
    <HarnessSidebar
      badges={{ waiting, sessions: working }}
      sessions={sidebarSessions(shells, steps)}
      dots={hasMcpFailures ? { settings: "warning" } : {}}
      {...(connectionProblem === undefined ? {} : { status: { connectionProblem } })}
      titlebarInset={isElectron && isMacPlatform(navigator.platform)}
    />
  );
}
