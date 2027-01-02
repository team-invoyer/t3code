import type { Suggestion } from "@t3tools/client-runtime/harness/waiting-items";
import type { HarnessCardAction } from "@t3tools/contracts/harnessWaiting";
import { useState } from "react";

import { type ActOnCard, cardAnswer } from "./useCard";
import { useSingleTap } from "./useSingleTap";

/**
 * The owner's answers to a suggestion in a list, given on the card as it is drawn now. After one
 * worked they stay off until the list shows the card's next version, or lets it go.
 */
export function useSuggestion(
  { environmentId, card }: Pick<Suggestion, "environmentId" | "card">,
  from: {
    /** The card's own computer is connected and lets this phone write. */
    readonly canWrite: boolean;
    readonly actOnCard: ActOnCard;
    readonly reread: () => void;
    /** Shows the whole brief and the repository, with a Start of its own. */
    readonly openBrief: () => void;
    readonly now: () => Date;
  },
): {
  readonly running: HarnessCardAction | null;
  /** Null while it can't be answered. */
  readonly act: ((action: HarnessCardAction) => void) | null;
  readonly error: string | null;
} {
  const { busy, run, error } = useSingleTap();
  const [tapped, setTapped] = useState<HarnessCardAction | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);
  const { seen } = card;

  const act = (action: HarnessCardAction) => {
    if (action === "accept" && card.startsAt !== "row") return from.openBrief();
    run(async () => {
      setTapped(action);
      const input = cardAnswer(card, action, from.now());
      const result = await from.actOnCard({ environmentId, input });
      if (result._tag === "Success") setAnswered(seen);
      from.reread();
      return result;
    });
  };
  return {
    running: busy ? tapped : null,
    act: busy || answered === seen || !from.canWrite ? null : act,
    error,
  };
}
