import { useAtomValue } from "@effect/atom-react";
import { type Computer, ownComputerIds } from "@t3tools/client-runtime/harness/computers";
import {
  type ChatSteps,
  createNextStepAtoms,
  ownersChats,
  type StepsAnswer,
} from "@t3tools/client-runtime/harness/next-steps";
import { ticketStepsOn } from "@t3tools/client-runtime/harness/ticket-groups";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { createChildThreadApprovalsAtom } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useQuietThreadShells } from "~/state/entities";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { allEnvironmentShellsBootstrappedAtom } from "~/state/shell";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";

import { computersAtom, useListedComputers } from "../computers";

/** Every computer, also one whose chats were never seen here: it may hold some that wait. */
export const environmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const primary = get(primaryEnvironmentIdAtom);
  const known = get(computersAtom).map(({ environmentId }) => environmentId);
  return primary === null || known.includes(primary) ? known : [primary, ...known];
}).pipe(Atom.withLabel("environment-data:harness-sessions:environments"));

/** The other computers that are not connected now. This one's silence always counts. */
const awayOnesAtom = Atom.make((get): ReadonlyArray<Computer> => {
  const primary = get(primaryEnvironmentIdAtom);
  return get(computersAtom).filter(
    ({ environmentId, connected }) => !connected && environmentId !== primary,
  );
}).pipe(Atom.withLabel("environment-data:harness-sessions:away-ones"));

export const awayAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(get(awayOnesAtom).map(({ environmentId }) => environmentId)),
).pipe(Atom.withLabel("environment-data:harness-sessions:away"));

const { chatStepsAtom, stepsAnswerAtom, chatStepAtom, carriedAtom } = createNextStepAtoms(
  connectionAtomRuntime,
  { environmentIdsAtom, awayAtom, shellsLoadedAtom: allEnvironmentShellsBootstrappedAtom },
);
export { chatStepAtom, chatStepsAtom };

/** The approval cards a chat shows for others: its children, and its ticket's sub-sessions. */
export const childThreadApprovalsAtom = createChildThreadApprovalsAtom({
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
  carriedAtom,
});

export const awayComputersAtom = Atom.make((get): ReadonlyArray<string> =>
  get(awayOnesAtom).map(({ name }) => name),
).pipe(Atom.withLabel("environment-data:harness-sessions:away-computers"));

export const useStepsAnswer = (): StepsAnswer => useAtomValue(stepsAnswerAtom);

const lostComputersAtom = Atom.make((get): string | null => {
  const names = get(computersAtom).flatMap(({ connected, name }) => (connected ? [] : [name]));
  return names.length === 0 ? null : names.join(", ");
}).pipe(Atom.withLabel("environment-data:harness-sessions:lost-computers"));

/** For the answer "lost": whose connection it is. Null with one computer, which has no name. */
export const useLostComputer = (): string | null => useAtomValue(lostComputersAtom);

/** The names of the computers whose chats may wait unseen. */
export const useAwayComputers = (): ReadonlyArray<string> => useAtomValue(awayComputersAtom);

const NO_STEP = Atom.make((): HarnessChatStep | null => null);

export const useChatStep = (threadRef: ScopedThreadRef | null): HarnessChatStep | null =>
  useAtomValue(threadRef === null ? NO_STEP : chatStepAtom(threadKey(threadRef)));

export const useChatSteps = (): ChatSteps => useAtomValue(chatStepsAtom);

export const useOwnersChats = () =>
  ownersChats(useQuietThreadShells(), useChatSteps(), useListedComputers());

/** What comes next for each ticket, on the owner's own computers. */
export const useTicketSteps = () =>
  ticketStepsOn(
    ownComputerIds(useAtomValue(computersAtom)),
    useQuietThreadShells(),
    useChatSteps(),
  );
