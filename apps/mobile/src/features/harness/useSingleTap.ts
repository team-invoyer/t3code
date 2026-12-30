import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type M, msg, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

/** Why a write that is not simply sent again did not work. */
export function writeFailure({ cause }: { readonly cause: Cause.Cause<unknown> }, m: M): string {
  const failure = AsyncResult.failure(cause);
  return isAtomCommandOutcomeUnknown(failure)
    ? m(msg("The connection was lost before the answer. Check first whether it was done."))
    : atomCommandFailureMessage(failure, m);
}

/**
 * Runs one write at a time: a second tap before the first one's answer does nothing. With `once`,
 * no tap does anything any more after one worked.
 */
export function useSingleTap(options?: { readonly once?: boolean }): {
  readonly busy: boolean;
  readonly run: (work: () => Promise<AtomCommandResult<unknown, unknown>>) => void;
  /** Why the last write failed, until the next one. */
  readonly error: string | null;
} {
  const m = useMessages();
  // Two taps can arrive before `busy` is drawn.
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = (work: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    void work()
      .then(
        (result) => (result._tag === "Success" ? null : writeFailure(result, m)),
        (cause: unknown) => errorDisplayMessage(cause, m) ?? String(cause),
      )
      .then((failure) => {
        if (failure === null && options?.once === true) return;
        running.current = false;
        setBusy(false);
        setError(failure);
      });
  };
  return { busy, run, error };
}
