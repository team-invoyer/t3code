import { nextMorning } from "@t3tools/client-runtime/harness/step-reply";
import { refusesTickets } from "@t3tools/client-runtime/harness/ticket-detail";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type HarnessCardAction,
  type HarnessOwnerCard,
  HarnessWaitingError,
} from "@t3tools/contracts/harnessWaiting";
import type { TicketWriteResult } from "@t3tools/contracts/tickets";
import * as Schema from "effect/Schema";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useSingleTap } from "./useSingleTap";

const isRefusal = Schema.is(HarnessWaitingError);

/** A card's answer as it goes out: for the version on screen, `later` until the next morning. */
export const cardAnswer = (
  { id, seen }: HarnessOwnerCard,
  action: HarnessCardAction,
  now: Date,
) => ({ id, action, seen, ...(action === "later" ? { until: nextMorning(now) } : {}) });

export type ActOnCard = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: ReturnType<typeof cardAnswer> & { readonly seenBrief?: true };
}) => Promise<AtomCommandResult<TicketWriteResult | null, unknown>>;

export type CardView =
  | { readonly kind: "shown"; readonly card: HarnessOwnerCard }
  | { readonly kind: "reading" }
  | { readonly kind: "gone" }
  | { readonly kind: "unread"; readonly message: string };

/**
 * One proposal of an agent and the owner's yes or no to it, on the computer that holds it. The
 * card on screen is the one that is answered: it changes only when the computer refused it as old,
 * or once it is started.
 */
export function useCard(
  { environmentId, cardId }: { readonly environmentId: EnvironmentId; readonly cardId: string },
  from: {
    readonly cardsAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<HarnessOwnerCard>, unknown>>;
    /** The card's own computer is connected and lets this phone write. */
    readonly canWrite: boolean;
    readonly actOnCard: ActOnCard;
    readonly onDone: () => void;
    readonly now: () => Date;
  },
): {
  readonly card: CardView;
  readonly message: { readonly tone: "danger" | "warning"; readonly text: string } | null;
  /** The answer on its way. */
  readonly running: HarnessCardAction | null;
  /** Null while there is nothing to answer, or no way to. */
  readonly act: ((action: HarnessCardAction) => void) | null;
} {
  const cards = useEnvironmentQuery(from.cardsAtom(environmentId));
  const { busy, run, error } = useSingleTap();
  const [shown, setShown] = useState<HarnessOwnerCard | null>(null);
  /** What the computer no longer takes; the list can still hold it for a moment. */
  const [old, setOld] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [tapped, setTapped] = useState<HarnessCardAction | null>(null);

  const listed = cards.data?.find(({ id }) => id === cardId) ?? null;
  // What was started can't be started again, whatever the owner still reads.
  const startedSince =
    !busy && !done && shown?.started === undefined && listed?.started !== undefined;
  if ((shown === null || startedSince) && listed !== null && listed.seen !== old) setShown(listed);

  const isRefused = refusesTickets(cards.failure);
  const card = (): CardView => {
    if (shown !== null && !isRefused) return { kind: "shown", card: shown };
    if (cards.isPending) return { kind: "reading" };
    if (cards.error !== null) return { kind: "unread", message: cards.error };
    return cards.data === null || listed !== null ? { kind: "reading" } : { kind: "gone" };
  };
  const showNext = (seen: string) => {
    setOld(seen);
    setShown(null);
  };
  const act = (card: HarnessOwnerCard, action: HarnessCardAction) => {
    const { seen } = card;
    run(async () => {
      setUnconfirmed(null);
      setTapped(action);
      const input = {
        ...cardAnswer(card, action, from.now()),
        // This view shows all that a suggested session is handed.
        ...(action === "accept" &&
          card.proposal.kind === "session" && { seenBrief: true as const }),
      };
      const result = await from.actOnCard({ environmentId, input });
      cards.refresh();
      if (result._tag !== "Success") {
        const refusal = squashAtomCommandFailure(result);
        if (isRefusal(refusal) && refusal.reason === "stale") showNext(seen);
      } else if (result.value?.outcome === "not_confirmed") {
        setUnconfirmed(result.value.message);
        showNext(seen);
      } else {
        setDone(true);
        from.onDone();
      }
      return result;
    });
  };

  return {
    card: card(),
    message:
      error !== null
        ? { tone: "danger", text: error }
        : unconfirmed !== null
          ? { tone: "warning", text: unconfirmed }
          : null,
    running: busy ? tapped : null,
    act:
      shown === null || done || isRefused || !from.canWrite
        ? null
        : (action: HarnessCardAction) => act(shown, action),
  };
}
