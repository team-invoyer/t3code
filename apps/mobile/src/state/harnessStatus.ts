import { createStatusAtoms } from "@t3tools/client-runtime/harness/status-list";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { chatStepsAtom, computersAtom } from "./harness";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";
import { createStatusFolds } from "./statusFolds";
import { environmentThreadShells } from "./threads";

/** What each ticket's sub-sessions do, over all computers. */
export const { ticketStatusesAtom, statusOfChatAtom, lastSeenAtom } = createStatusAtoms(
  connectionAtomRuntime,
  {
    computersAtom,
    shellsAtom: environmentThreadShells.quietThreadShellsAtom,
    liveShellsAtom: environmentThreadShells.threadShellsAtom,
    chatStepsAtom,
  },
);

export const { statusFoldedAtom, setStatusFolded } = createStatusFolds(
  { preferencesAtom: mobilePreferencesAtom, savePreferences: saveMobilePreferences },
  appAtomRegistry,
);

/** The owner reads the chat: its list makes room. One that starts later still opens by itself. */
export function foldStatusOf(threadRef: ScopedThreadRef) {
  const list = appAtomRegistry.get(statusOfChatAtom(threadRef));
  const key = threadKey(threadRef);
  if (list === null || list.rows.length === 0 || appAtomRegistry.get(statusFoldedAtom(key))) return;
  setStatusFolded(key, true);
}
