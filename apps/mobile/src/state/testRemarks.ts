import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import type { TestRemark } from "../persistence/mobile-preferences";
import { appAtomRegistry } from "./atom-registry";
import { createKeptDrafts } from "./keptDrafts";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";

const { atom: remarksAtom, clear } = createKeptDrafts(
  "testRemarks",
  { preferencesAtom: mobilePreferencesAtom, savePreferences: saveMobilePreferences },
  appAtomRegistry,
);
/** Stands for the question where the owner writes about a test that asks nothing. */
export const NO_QUESTION = "none";
const NONE: TestRemark = { text: "", asked: "" };
const keyOf = (environmentId: EnvironmentId, ticket: string) => `${environmentId} ${ticket}`;
const remarkByKey = Atom.family((key: string) =>
  Atom.make((get) => get(remarksAtom)[key] ?? NONE).pipe(
    Atom.withLabel(`mobile:test-remark:${key}`),
  ),
);

/** Forgets what was written for a computer that is removed. */
export const clearTestRemarks = (environmentId: EnvironmentId): Promise<void> =>
  clear((key) => key.startsWith(keyOf(environmentId, "")));

/** What the owner wrote under "Not right" and did not send. By ticket: it outlives its question. */
export const testRemarkAtom = (environmentId: EnvironmentId, ticket: string) =>
  remarkByKey(keyOf(environmentId, ticket));

export function writeTestRemark(
  environmentId: EnvironmentId,
  ticket: string,
  remark: TestRemark,
): void {
  const key = keyOf(environmentId, ticket);
  const { [key]: _before, ...others } = appAtomRegistry.get(remarksAtom);
  appAtomRegistry.set(remarksAtom, remark.text === "" ? others : { ...others, [key]: remark });
}
