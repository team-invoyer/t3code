/**
 * A Fable council review of one ticket. No server source yet (parked): the council skill's
 * records would feed this shape.
 */
export type CouncilSeverity = "high" | "medium" | "low";
export type CouncilDecision = "agree" | "reopen";

export type CouncilVerdict =
  | { readonly kind: "fixed"; readonly commit: string }
  | { readonly kind: "parked" }
  | {
      readonly kind: "rejected";
      /** What Fable claimed and why Opus rejected it; the owner agrees or reopens. */
      readonly fable: string;
      readonly opus: string;
    };

export interface CouncilFinding {
  readonly id: string;
  readonly lensId: string;
  readonly severity: CouncilSeverity;
  readonly title: string;
  readonly location: string;
  readonly verdict: CouncilVerdict;
}

export interface CouncilLens {
  readonly id: string;
  readonly name: string;
  readonly part: 1 | 2;
  /** Part 1 plan review has no score, only findings sent into the question sweep. */
  readonly scores: ReadonlyArray<number>;
  readonly note: string | null;
  readonly summary: string | null;
}

export interface CouncilReview {
  readonly ticket: string;
  readonly title: string;
  readonly round: number;
  readonly rounds: number;
  readonly target: number;
  readonly brief: string;
  readonly lenses: ReadonlyArray<CouncilLens>;
  readonly findings: ReadonlyArray<CouncilFinding>;
  readonly diff: {
    readonly branch: string;
    readonly range: string;
    readonly code: string;
    readonly skipped: string;
  };
  readonly usage: {
    readonly total: string;
    readonly estimate: string;
    readonly share: number;
    readonly parts: ReadonlyArray<{ readonly label: string; readonly tokens: string }>;
  };
}

export function findingCounts(findings: ReadonlyArray<CouncilFinding>) {
  const counts = { fixed: 0, parked: 0, rejected: 0 };
  for (const finding of findings) counts[finding.verdict.kind] += 1;
  return counts;
}
