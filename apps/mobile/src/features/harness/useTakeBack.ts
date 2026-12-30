import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTestInput } from "@t3tools/contracts/harnessTests";
import { useRef, useState } from "react";

import { useSingleTap } from "./useSingleTap";

/**
 * The owner's "Don't put it live yet", for a test that waits for another computer. Give it a place
 * that outlives the step: what it says when it fails is mostly about a step that is gone.
 */
export function useTakeBack(
  {
    environmentId,
    since,
    ...test
  }: HarnessTestInput & {
    readonly environmentId: EnvironmentId;
    /** Since when the step waits: another one can be taken back again. */
    readonly since: string | null;
  },
  from: {
    /** The test's computer is connected and lets this phone do it. */
    readonly canSend: boolean;
    /** Asks once more. */
    readonly ask: (answer: {
      readonly onConfirm: () => void;
      readonly onCancel: () => void;
    }) => void;
    readonly send: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: HarnessTestInput;
    }) => Promise<AtomCommandResult<{ readonly said?: string | undefined }, unknown>>;
    readonly recordVisit: () => void;
  },
): {
  readonly busy: boolean;
  /** Null while it can't be pressed. */
  readonly press: (() => void) | null;
  /** Why it did not work. */
  readonly error: string | null;
  /** What the test's computer said once it worked, until another step comes. */
  readonly said: string | null;
} {
  const { busy, run, error } = useSingleTap();
  const [taken, setTaken] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (said !== null && since !== null && since !== taken) setSaid(null);
  // Two taps can arrive before the question is on screen.
  const asking = useRef(false);

  const send = () =>
    run(async () => {
      const result = await from.send({ environmentId, input: test });
      if (result._tag === "Success") {
        setTaken(since);
        setSaid(result.value.said ?? null);
        from.recordVisit();
      }
      return result;
    });
  const press = () => {
    if (asking.current) return;
    asking.current = true;
    from.ask({
      onCancel: () => {
        asking.current = false;
      },
      onConfirm: () => {
        asking.current = false;
        send();
      },
    });
  };
  return { busy, press: busy || !from.canSend || taken === since ? null : press, error, said };
}
