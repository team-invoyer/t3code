import { HarnessCouncilReview } from "@t3tools/contracts/harnessCouncil";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { maskTokens } from "../gate/maskSecrets.ts";
import { type HarnessStateError, jsonState } from "../units/jsonState.ts";

const TEXT_CHARS = 500;
const KEPT = 200;

type Finding = HarnessCouncilReview["findings"][number];

/** A review as the agent gives it. What it leaves out is stored as null: not recorded. */
export interface CouncilRecord extends Pick<
  HarnessCouncilReview,
  "ticketCode" | "target" | "round" | "scores"
> {
  readonly findings: ReadonlyArray<
    Pick<Finding, "id" | "severity" | "title" | "verdict"> & {
      readonly [Key in "location" | "claim" | "reason" | "commit"]?: string | undefined;
    }
  >;
  readonly diff?: HarnessCouncilReview["diff"] | undefined;
  readonly tokens?: number | undefined;
}

export class CouncilStore extends Context.Service<
  CouncilStore,
  {
    /** Replaces the ticket's record of the same target and round. */
    readonly record: (
      review: CouncilRecord,
    ) => Effect.Effect<
      { readonly replaced: boolean; readonly textsCut: number },
      HarnessStateError
    >;
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<HarnessCouncilReview>, HarnessStateError>;
  }
>()("t3/harness/council/CouncilStore") {}

const make = Effect.gen(function* () {
  const state = yield* jsonState("harness-council.json", Schema.Array(HarnessCouncilReview), []);
  return CouncilStore.of({
    record: Effect.fn("CouncilStore.record")(function* (review) {
      let textsCut = 0;
      // A reviewer quotes code, and code can hold a token: masked before the cut, which could split it.
      const text = (value: string) => {
        const chars = Array.from(maskTokens(value.trim()));
        if (chars.length <= TEXT_CHARS) return chars.join("");
        textsCut += 1;
        return `${chars.slice(0, TEXT_CHARS - 1).join("")}…`;
      };
      const textOrNull = (value: string | undefined) => text(value ?? "") || null;
      const { ticketCode, target, round, diff, tokens } = review;
      const next: HarnessCouncilReview = {
        ticketCode,
        target,
        round,
        recordedAt: DateTime.formatIso(yield* DateTime.now),
        scores: review.scores.map(({ lens, score }) => ({ lens: text(lens), score })),
        findings: review.findings.map((finding) => ({
          id: text(finding.id),
          severity: finding.severity,
          title: text(finding.title),
          location: textOrNull(finding.location),
          verdict: finding.verdict,
          claim: textOrNull(finding.claim),
          reason: textOrNull(finding.reason),
          commit: textOrNull(finding.commit),
        })),
        diff: diff ?? null,
        tokens: tokens ?? null,
      };
      const replaced = yield* state.update((reviews) => {
        const others = reviews.filter(
          (other) =>
            other.ticketCode !== ticketCode || other.target !== target || other.round !== round,
        );
        return Effect.succeed([
          others.length < reviews.length,
          [next, ...others].slice(0, KEPT),
        ] as const);
      });
      return { replaced, textsCut };
    }),
    list: state.read,
  });
});

export const layer = Layer.effect(CouncilStore, make);
