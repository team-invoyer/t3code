import { useAtomValue } from "@effect/atom-react";
import type { Computer, TicketHome } from "@t3tools/client-runtime/harness/computers";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

export const NO_HOME = Atom.make((): TicketHome | null => null);

/** The atom's last value while it says null, as a ticket's home does whenever it is asked again. */
export const keepLast = <A>(atom: Atom.Atom<A | null>): Atom.Atom<A | null> =>
  Atom.make((get): A | null => get(atom) ?? Option.getOrNull(get.self<A | null>()));

/** Every computer of the owner's can read a ticket from Invoyer: who does while its own is off. */
export const helperOf = (
  { connected }: Computer,
  computers: ReadonlyArray<Computer>,
): Computer | undefined =>
  connected ? undefined : computers.find((other) => other.connected && other.isOwn === true);

export type TicketPlace =
  | {
      /** `asking`: where the ticket's chat runs is not known yet. */
      readonly kind: "asking" | "notACode" | "unknownComputer";
    }
  | {
      readonly kind: "found";
      readonly code: string;
      /** The ticket's own computer, else the one that listed it. All of its page goes there. */
      readonly computer: Computer;
      /** The ticket's open chat; null when it can only be started. */
      readonly chat: ScopedThreadRef | null;
    };

/** What a ticket's route is about. Its text can come from a link, so nothing is asked before it is checked. */
export function useTicketPlace(
  params: { readonly environmentId: string; readonly code: string },
  from: {
    readonly computersAtom: Atom.Atom<ReadonlyArray<Computer>>;
    readonly computersReady: boolean;
    readonly ticketHomeAtom: (code: string) => Atom.Atom<TicketHome | null>;
  },
): TicketPlace {
  const computers = useAtomValue(from.computersAtom);
  const code = harnessTaskCode(params.code);
  const listedBy = computers.find(({ environmentId }) => environmentId === params.environmentId);
  const home = useAtomValue(
    code === null || listedBy === undefined ? NO_HOME : from.ticketHomeAtom(code),
  );
  if (code === null) return { kind: "notACode" };
  if (!from.computersReady) return { kind: "asking" };
  if (listedBy === undefined) return { kind: "unknownComputer" };
  if (home === null) return { kind: "asking" };
  if (home.kind !== "on") return { kind: "found", code, computer: listedBy, chat: null };
  const { environmentId } = home.computer;
  return {
    kind: "found",
    code,
    computer: computers.find((one) => one.environmentId === environmentId) ?? home.computer,
    chat: { environmentId, threadId: home.threadId },
  };
}
