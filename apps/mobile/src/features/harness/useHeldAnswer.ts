import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTestInput } from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import { use } from "react";

import { writeFailure } from "./useSingleTap";

type Taking =
  | { readonly state: "going" }
  | { readonly state: "taken"; readonly said: string | null }
  | { readonly state: "refused"; readonly why: string };

/** By computer and question: the sheet for what is not right lies over the page that takes the yes back. */
const takingAtoms = Atom.family((key: string) =>
  Atom.make<{ readonly since: string; readonly taking: Taking } | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`mobile:harness:taking-back:${key}`),
  ),
);
const takingAtom = (environmentId: EnvironmentId, requestId: RuntimeRequestId) =>
  takingAtoms(JSON.stringify([environmentId, requestId]));

export interface TakenBack {
  /** `said`: what the server says to it. */
  readonly taken: { readonly said: string | null } | null;
  /** Why it did not work: mostly that it was too late. */
  readonly error: string | null;
}

const takenBack = (taking: Taking | undefined): TakenBack => ({
  taken: taking?.state === "taken" ? { said: taking.said } : null,
  error: taking?.state === "refused" ? taking.why : null,
});

export const useTakenBack = (
  environmentId: EnvironmentId,
  requestId: RuntimeRequestId,
): TakenBack => takenBack(useAtomValue(takingAtom(environmentId, requestId))?.taking);

/** The owner's way out of a yes that still waits for the checks of its pull request. */
export function useHeldAnswer(
  {
    environmentId,
    requestId,
    since,
    ...input
  }: HarnessTestInput & {
    readonly environmentId: EnvironmentId;
    readonly requestId: RuntimeRequestId;
    /** Since when the yes waits; null without one. */
    readonly since: string | null;
  },
  from: {
    readonly canSend: boolean;
    readonly send: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: HarnessTestInput;
    }) => Promise<AtomCommandResult<{ readonly said?: string | undefined }, unknown>>;
  },
): TakenBack & {
  readonly busy: boolean;
  /** Null while there is nothing to take back, or it can't be done. */
  readonly takeBack: (() => void) | null;
} {
  const m = useMessages();
  const registry = use(RegistryContext);
  const atom = takingAtom(environmentId, requestId);
  const last = useAtomValue(atom);
  // Another yes after it waits anew.
  const current = since === null || last?.since === since ? last?.taking : undefined;

  const takeBack = () => {
    const now = registry.get(atom);
    // Two taps can arrive before the first one is drawn.
    if (since === null || (now?.since === since && now.taking.state !== "refused")) return;
    const set = (taking: Taking) => registry.set(atom, { since, taking });
    set({ state: "going" });
    const settle = (result: Awaited<ReturnType<typeof from.send>>) =>
      set(
        result._tag === "Success"
          ? { state: "taken", said: result.value.said ?? null }
          : { state: "refused", why: writeFailure(result, m) },
      );
    void from
      .send({ environmentId, input })
      .then(settle, (defect: unknown) => settle(AsyncResult.failure(Cause.die(defect))));
  };
  const isOpen = current === undefined || current.state === "refused";
  return {
    ...takenBack(current),
    busy: current?.state === "going",
    takeBack: since !== null && from.canSend && isOpen ? takeBack : null,
  };
}
