/**
 * Council reviews an agent recorded with `record_council_review`: read-only for the owner, who
 * answers a rejected finding in the session itself.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthOrchestrationReadScope } from "./auth.ts";

export const HARNESS_COUNCIL_WS_METHODS = {
  list: "harnessCouncil.list",
} as const;

export const HARNESS_COUNCIL_RPC_SCOPES = {
  [HARNESS_COUNCIL_WS_METHODS.list]: AuthOrchestrationReadScope,
} as const;

export const HarnessCouncilTarget = Schema.Literals(["plan", "diff"]);
export type HarnessCouncilTarget = typeof HarnessCouncilTarget.Type;

export const HarnessCouncilSeverity = Schema.Literals(["High", "Medium", "Low"]);
export type HarnessCouncilSeverity = typeof HarnessCouncilSeverity.Type;

export const HarnessCouncilVerdict = Schema.Literals(["fixed", "parked", "rejected"]);
export type HarnessCouncilVerdict = typeof HarnessCouncilVerdict.Type;

/** null: the agent did not record it. */
export const HarnessCouncilFinding = Schema.Struct({
  id: Schema.String,
  severity: HarnessCouncilSeverity,
  title: Schema.String,
  location: Schema.NullOr(Schema.String),
  verdict: HarnessCouncilVerdict,
  claim: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  commit: Schema.NullOr(Schema.String),
});
export type HarnessCouncilFinding = typeof HarnessCouncilFinding.Type;

export const HarnessCouncilDiff = Schema.Struct({
  files: Schema.Int,
  added: Schema.Int,
  removed: Schema.Int,
});

/** One round on one target. A ticket has at most one record per target and round. */
export const HarnessCouncilReview = Schema.Struct({
  ticketCode: Schema.String,
  target: HarnessCouncilTarget,
  round: Schema.Int,
  recordedAt: Schema.String,
  scores: Schema.Array(Schema.Struct({ lens: Schema.String, score: Schema.Number })),
  findings: Schema.Array(HarnessCouncilFinding),
  diff: Schema.NullOr(HarnessCouncilDiff),
  tokens: Schema.NullOr(Schema.Int),
});
export type HarnessCouncilReview = typeof HarnessCouncilReview.Type;

export class HarnessCouncilError extends Schema.TaggedError<HarnessCouncilError>()(
  "HarnessCouncilError",
  { detail: Schema.String },
) {
  override get message(): string {
    return `The council reviews could not be read: ${this.detail}`;
  }
}

export const HarnessCouncilRpcs = RpcGroup.make(
  /** Newest first. */
  Rpc.make(HARNESS_COUNCIL_WS_METHODS.list, {
    payload: Schema.Struct({}),
    success: Schema.Array(HarnessCouncilReview),
    error: HarnessCouncilError,
  }),
);
