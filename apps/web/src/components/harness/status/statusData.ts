import { createStatusAtoms } from "@t3tools/client-runtime/harness/status-list";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentThreadShells } from "~/state/threads";

import { computersAtom } from "../computers";
import { chatStepsAtom } from "../steps/nextSteps";

/** What each ticket's sub-sessions do, over all computers. */
export const {
  units: statusUnitsQuery,
  ticketStatusesAtom,
  statusOfChatAtom,
  lastSeenAtom,
} = createStatusAtoms(connectionAtomRuntime, {
  computersAtom,
  shellsAtom: environmentThreadShells.quietThreadShellsAtom,
  liveShellsAtom: environmentThreadShells.threadShellsAtom,
  chatStepsAtom,
});
