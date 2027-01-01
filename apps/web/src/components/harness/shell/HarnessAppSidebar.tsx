import { ownersChats } from "@t3tools/client-runtime/harness/next-steps";
import { connectionLost } from "@t3tools/client-runtime/harness/step-copy";
import {
  openSessions,
  ownListStatus,
  sidebarSessions,
} from "@t3tools/client-runtime/harness/ticket-groups";
import { useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { isElectron } from "~/env";
import { isMacPlatform } from "~/lib/utils";
import { useQuietThreadShells } from "~/state/entities";
import { hasMcpFailuresAtom } from "~/state/presentation";

import { useListedComputers } from "../computers";
import { NewComputers } from "../live/NewComputers";
import { useChatSteps, useLostComputer, useStepsAnswer } from "../steps/nextSteps";
import { useHarnessConnectionProblem } from "../waiting/harnessWaitingData";
import { HarnessSidebar } from "./HarnessSidebar";

/** The sidebar with the counts the app already knows; the rest wait for their screens' data. */
export function HarnessAppSidebar() {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const steps = useChatSteps();
  const answer = useStepsAnswer();
  const setupProblem = useHarnessConnectionProblem();
  const m = useMessages();
  const lost = useLostComputer();
  // The heading of these two says it.
  const isInHeading = useLocation({
    select: ({ pathname }) => pathname === "/today" || pathname === "/waiting",
  });
  // Without the server's answer a missing count would read as nothing waiting.
  const connectionProblem =
    answer === "lost"
      ? isInHeading
        ? undefined
        : connectionLost(lost, m)
      : answer === "silent"
        ? gt`No answer about your chats`
        : setupProblem;
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const listed = useListedComputers();
  const waiting = ownersChats(shells, steps, listed).waiting.length;
  const working = shells.filter(
    (shell) => listed.has(shell.environmentId) && ownListStatus(shell, steps) === "working",
  ).length;
  return (
    <HarnessSidebar
      badges={{ waiting, sessions: working }}
      sessions={openSessions(sidebarSessions(shells, steps, listed))}
      notice={<NewComputers />}
      dots={hasMcpFailures ? { settings: "warning" } : {}}
      {...(connectionProblem === undefined ? {} : { status: { connectionProblem } })}
      titlebarInset={isElectron && isMacPlatform(navigator.platform)}
    />
  );
}
