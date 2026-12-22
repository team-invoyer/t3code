import type { TestingRun } from "../session/testingRun";

/** Where a run stands for the owner; `waiting` is the only one that needs them now. */
export type RunState =
  | { readonly kind: "waiting"; readonly on: "sign-off" | "production" | number }
  | { readonly kind: "feedback" }
  | { readonly kind: "unfinished" }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "confirmed" | "declined"; readonly production: boolean };

function runState({ steps, signOff, production }: TestingRun): RunState {
  const asking = steps.find((step) => step.state === "asking");
  if (asking !== undefined) return { kind: "waiting", on: asking.n };
  if (production?.state === "asking") return { kind: "waiting", on: "production" };
  if (signOff?.state === "asking") return { kind: "waiting", on: "sign-off" };
  if (steps.some((step) => step.state === "feedback")) return { kind: "feedback" };
  if (steps.some((step) => step.state === "pending")) return { kind: "unfinished" };
  const answer = production ?? signOff;
  if (answer === null || answer.state === "asking") return { kind: "unconfirmed" };
  return { kind: answer.state, production: production !== null };
}

/** Runs waiting on the owner first; `runs` is already newest first. */
export const runRows = (runs: ReadonlyArray<TestingRun>) =>
  runs
    .map((run) => ({ run, state: runState(run) }))
    .toSorted((a, b) => Number(b.state.kind === "waiting") - Number(a.state.kind === "waiting"));
