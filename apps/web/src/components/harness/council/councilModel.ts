import type {
  HarnessCouncilReview,
  HarnessCouncilVerdict,
} from "@t3tools/contracts/harnessCouncil";

/** The council's own target: a lens below it goes into the review packet as an open risk. */
export const COUNCIL_TARGET_SCORE = 8;

/** The reviews of each ticket; tickets and reviews keep the server's order, newest first. */
export function reviewsByTicket(
  reviews: ReadonlyArray<HarnessCouncilReview>,
): ReadonlyMap<string, ReadonlyArray<HarnessCouncilReview>> {
  const tickets = new Map<string, Array<HarnessCouncilReview>>();
  for (const review of reviews) {
    const known = tickets.get(review.ticketCode);
    if (known === undefined) tickets.set(review.ticketCode, [review]);
    else known.push(review);
  }
  return tickets;
}

/** One row per lens, one score per given round; null where the round has no score for the lens. */
export function lensScores(rounds: ReadonlyArray<HarnessCouncilReview>) {
  const lenses = new Set(rounds.flatMap((round) => round.scores.map(({ lens }) => lens)));
  return [...lenses].map((lens) => ({
    lens,
    scores: rounds.map((round) => round.scores.find((score) => score.lens === lens)?.score ?? null),
  }));
}

export function verdictCounts(review: HarnessCouncilReview): Record<HarnessCouncilVerdict, number> {
  const counts = { fixed: 0, parked: 0, rejected: 0 };
  for (const finding of review.findings) counts[finding.verdict] += 1;
  return counts;
}
