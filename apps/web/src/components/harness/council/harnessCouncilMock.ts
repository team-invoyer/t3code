// oxlint-disable t3code/no-untranslated-copy -- mock server data until the U12 RPCs are wired; real text comes from the server
import type { CouncilReview } from "./councilModel";

/** Paper 08 Council, until council records have a server source (parked). */
export const MOCK_COUNCIL_REVIEW: CouncilReview = {
  ticket: "KAS-051",
  title: "Seller payouts",
  round: 2,
  rounds: 2,
  target: 8,
  brief: "Large diff, risk-flagged: payments. Target 8/10, stops after 2 rounds.",
  lenses: [
    { id: "plan", name: "Plan review", part: 1, scores: [], note: "5 into sweep", summary: null },
    { id: "correctness", name: "Correctness", part: 2, scores: [6, 8], note: null, summary: null },
    {
      id: "conformance",
      name: "Plan conformance",
      part: 2,
      scores: [7, 9],
      note: null,
      summary: null,
    },
    {
      id: "security",
      name: "Security and data",
      part: 2,
      scores: [5, 8],
      note: null,
      summary:
        "Fable read 640 lines of code against the base, the spec, the plan and the payout service around them. It wrote no code.",
    },
    { id: "tests", name: "Test quality", part: 2, scores: [7, 7], note: null, summary: null },
  ],
  findings: [
    {
      id: "f-replay",
      lensId: "security",
      severity: "high",
      title: "Replayed payout webhook pays twice",
      location: "app/Services/PayoutService.php:88",
      verdict: { kind: "fixed", commit: "4be19c2" },
    },
    {
      id: "f-export",
      lensId: "security",
      severity: "medium",
      title: "Seller can open another seller's export",
      location: "app/…/PayoutExportController.php:41",
      verdict: { kind: "fixed", commit: "4be19c2" },
    },
    {
      id: "f-iban",
      lensId: "security",
      severity: "medium",
      title: "Seller IBAN stored as plain text",
      location: "…_create_payout_requests_table.php:22",
      verdict: { kind: "parked" },
    },
    {
      id: "f-cent",
      lensId: "security",
      severity: "low",
      title: "Split payout over 3+ sellers loses a cent",
      location: "app/Services/PayoutSplitter.php:57",
      verdict: {
        kind: "rejected",
        fable: "Float division before rounding: 100.01 € over 3 sellers pays 100.00 €.",
        opus: "Integer cents end to end, remainder to the first seller. A test already covers it.",
      },
    },
  ],
  diff: {
    branch: "feature/KAS-051",
    range: "9c41e07 → 4be19c2",
    code: "640 lines · 14 files",
    skipped: "38 generated, lock files",
  },
  usage: {
    total: "612k",
    estimate: "large tier est. 1–1.5M",
    share: 0.41,
    parts: [
      { label: "Plan review · Part 1", tokens: "64k" },
      { label: "Round 1 · 4 lenses", tokens: "402k" },
      { label: "Round 2 · changed parts", tokens: "146k" },
    ],
  },
};
