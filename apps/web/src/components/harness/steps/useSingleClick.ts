import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";

/** What it was told a chat may never begin with. */
const NEVER_BEGAN_MS = 60_000;

/**
 * One click at a time: a second one while the first is under way, or after it worked, does
 * nothing. The buttons come back with the chat's next step, with an error, or after a minute.
 */
export function useSingleClick() {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const run = (title: string, work: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const release = () => {
      inFlight.current = false;
      setBusy(false);
    };
    void work().then((result) => {
      if (result._tag === "Success") return void setTimeout(release, NEVER_BEGAN_MS);
      release();
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      });
    });
  };
  return { busy, run };
}
