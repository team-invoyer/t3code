import * as Context from "effect/Context";

/** Why a run was cut off: refused for a usage limit, or Claude could not be reached. */
export type CutReason = "limit" | "unreachable";

/** A run that was cut off and may go on by itself. */
export interface CutRun {
  readonly threadId: string;
  readonly runId: string;
}

/**
 * The cut runs on hold: their threads wait to go on, for an account or for Claude. The supervisor keeps them; the orchestrator, which
 * cannot import it without a cycle, reads here that such a run has no result yet.
 */
export class CutRuns extends Context.Service<
  CutRuns,
  { readonly waits: (run: CutRun) => boolean }
>()("t3/harness/units/CutRuns") {}
