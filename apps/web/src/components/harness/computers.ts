import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  type Computer,
  createComputerAtoms,
  type TicketHome,
} from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSummaries } from "~/state/presentation";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentThreadShells } from "~/state/threads";

/** Every switched-on computer with Resolver, this one first. */
export const computersAtom = Atom.make((get): ReadonlyArray<Computer> => {
  const primary = get(primaryEnvironmentIdAtom);
  return get(environmentSummaries.environmentsAtom)
    .filter(({ isEnabled }) => isEnabled)
    .map(({ environmentId, environmentLabel, connectionState }) => ({
      environmentId,
      name: environmentLabel,
      connected: connectionState === "connected",
    }))
    .toSorted((a, b) => Number(b.environmentId === primary) - Number(a.environmentId === primary));
}).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("harness:computers"));

/** Start and Open ask every computer; their atoms know which one has a ticket. */
export const { continueSession, ticketHomeAtom, startChoicesAtom } = createComputerAtoms(
  connectionAtomRuntime,
  { computersAtom, shellsAtom: environmentThreadShells.threadShellsAtom },
);

/** `ticketHomeAtom` of all these codes, joined by spaces: a list needs to know every one at once. */
export const ticketHomesAtom = Atom.family((codes: string) =>
  Atom.make(
    (get): ReadonlyMap<string, TicketHome | null> =>
      new Map(codes.split(" ").map((code) => [code, get(ticketHomeAtom(code))])),
  ).pipe(Atom.withLabel("harness:ticket-homes")),
);

export const pickedComputerAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("harness:picked-computer"),
);

/** The computer whose projects, sessions, rules and so on the pages show: this one unless picked. */
export const chosenComputerAtom = Atom.make((get): EnvironmentId | null => {
  const picked = get(pickedComputerAtom);
  const computers = get(computersAtom);
  if (computers.some(({ environmentId }) => environmentId === picked)) return picked;
  const first = computers.length > 1 ? computers[0]!.environmentId : null;
  return get(primaryEnvironmentIdAtom) ?? first;
}).pipe(Atom.withLabel("harness:chosen-computer"));

/**
 * Who to read Invoyer through, best first: its tickets are the same from every computer. A
 * computer that is off is asked only when no other one is there.
 */
export const invoyerReadersAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const chosen = get(chosenComputerAtom);
  const connected = get(computersAtom).flatMap(({ environmentId, connected }) =>
    connected ? [environmentId] : [],
  );
  if (chosen === null || connected.length === 0) return chosen === null ? [] : [chosen];
  return connected.toSorted((a, b) => Number(b === chosen) - Number(a === chosen));
}).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("harness:invoyer-readers"));

/** What a read that failed waits for. */
export interface Connections {
  /** The connected computers, joined by spaces. */
  readonly connected: string;
  /** The pages' computer is being reached for the first time: a failure now says nothing yet. */
  readonly connecting: boolean;
}

export const connectionsAtom = Atom.make((get): Connections => {
  const chosen = get(chosenComputerAtom);
  return {
    connected: get(computersAtom)
      .flatMap(({ environmentId, connected }) => (connected ? [environmentId] : []))
      .join(" "),
    connecting: get(environmentSummaries.environmentsAtom).some(
      ({ environmentId, connectionState }) =>
        environmentId === chosen && connectionState === "connecting",
    ),
  };
}).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("harness:connections"));

/** The computer while it is not connected, else null. The only one there is has the app's own words. */
export const offlineComputerAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): Computer | null => {
    const computers = get(computersAtom);
    const computer = computers.find((entry) => entry.environmentId === environmentId);
    return computers.length > 1 && computer?.connected === false ? computer : null;
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel(`harness:offline:${environmentId}`)),
);

const severalComputersAtom = Atom.make((get) => get(computersAtom).length > 1).pipe(
  Atom.withLabel("harness:several-computers"),
);

export const useComputers = (): ReadonlyArray<Computer> => useAtomValue(computersAtom);
/** With one computer nothing says where it is, and nothing asks. */
export const useSeveralComputers = (): boolean => useAtomValue(severalComputersAtom);
export const useChosenComputerId = (): EnvironmentId | null => useAtomValue(chosenComputerAtom);
/** The chosen computer while it is another one: null as long as the page shows "this Mac". */
export function useOtherComputer(): Computer | null {
  const chosen = useChosenComputerId();
  const here = useAtomValue(primaryEnvironmentIdAtom);
  const computers = useComputers();
  return chosen === here
    ? null
    : (computers.find(({ environmentId }) => environmentId === chosen) ?? null);
}
export const usePickComputer = () => useAtomSet(pickedComputerAtom);
const NO_COMPUTER = Atom.make((): Computer | null => null);
export const useOfflineComputer = (environmentId: EnvironmentId | null): Computer | null =>
  useAtomValue(environmentId === null ? NO_COMPUTER : offlineComputerAtom(environmentId));

/** "Mac B", or "Mac B · not connected". */
export function useComputerLabel(): (computer: Computer) => string {
  const gt = useGT();
  return ({ name, connected }) => (connected ? name : gt`${{ computer: name }} · not connected`);
}
