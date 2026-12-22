import * as Context from "effect/Context";

/** A run that ended because Claude could not be reached. */
export interface CutRun {
  readonly threadId: string;
  readonly runId: string;
}

/**
 * The cut runs whose threads wait to go on. The supervisor keeps them; the orchestrator, which
 * cannot import it without a cycle, reads here that such a run has no result yet.
 */
export class CutRuns extends Context.Service<
  CutRuns,
  { readonly waits: (run: CutRun) => boolean }
>()("t3/harness/units/CutRuns") {}
