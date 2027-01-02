import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { appAtomRegistry } from "./atom-registry";
import { createKeptDrafts } from "./keptDrafts";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";

const { atom, clear } = createKeptDrafts(
  "questionDrafts",
  { preferencesAtom: mobilePreferencesAtom, savePreferences: saveMobilePreferences },
  appAtomRegistry,
);

/** Half-given answers to the chats' questions, by `userInputDraftKey`. */
export const userInputDraftsByRequestKeyAtom = atom;

/** Forgets the half-given answers to a computer that is removed. */
export const clearQuestionDrafts = (environmentId: EnvironmentId): Promise<void> =>
  clear((key) => key.startsWith(`${JSON.stringify([environmentId]).slice(0, -1)},`));
