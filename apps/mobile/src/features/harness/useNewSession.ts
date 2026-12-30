import { useAtomValue } from "@effect/atom-react";
import {
  type Computer,
  type StartChoice,
  startPlan,
  type TicketHome,
} from "@t3tools/client-runtime/harness/computers";
import {
  isAtomCommandOutcomeUnknown,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { useSingleTap } from "./useSingleTap";

const NO_HOME = Atom.make((): TicketHome | null => null);
const NO_CHOICES = Atom.make((): ReadonlyArray<StartChoice> | null => null);

/** Where a ticket's chat is, where it can start, and the one start. */
export function useNewSession(
  typed: { readonly code: string | null; readonly settledCode: string | null },
  from: {
    readonly ticketHomeAtom: (code: string) => Atom.Atom<TicketHome | null>;
    readonly startChoicesAtom: (code: string) => Atom.Atom<ReadonlyArray<StartChoice> | null>;
    readonly lastUsed: EnvironmentId | null;
    readonly continueSession: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly code: string };
    }) => Promise<AtomCommandResult<{ readonly threadId: string }, unknown>>;
    readonly onStarted: (environmentId: EnvironmentId, threadId: string) => void;
  },
) {
  const { busy, run, error } = useSingleTap();
  const [picked, setPicked] = useState<{
    readonly code: string | null;
    readonly environmentId: EnvironmentId;
  } | null>(null);
  const [triedCode, setTriedCode] = useState<string | null>(null);
  const [unanswered, setUnanswered] = useState<{
    readonly code: string;
    readonly computer: Computer;
  } | null>(null);

  // ABC-1 is a code too: nothing is asked or started before the owner stopped typing ABC-160.
  const code = typed.code === typed.settledCode ? typed.code : null;
  const home = useAtomValue(code === null ? NO_HOME : from.ticketHomeAtom(code));
  const choices = useAtomValue(
    code === null || home?.kind === "on" ? NO_CHOICES : from.startChoicesAtom(code),
  );
  const { on, mayHaveIt, may } = startPlan({
    home,
    choices,
    picked: picked?.code === code ? picked.environmentId : null,
    lastUsed: from.lastUsed,
    unanswered: unanswered?.code === code ? unanswered.computer : null,
  });

  const start = () => {
    if (code === null || on === null) return;
    const { environmentId } = on;
    run(async () => {
      setTriedCode(code);
      const result = await from.continueSession({ environmentId, input: { code } });
      if (AsyncResult.isSuccess(result)) from.onStarted(environmentId, result.value.threadId);
      else if (isAtomCommandOutcomeUnknown(result)) setUnanswered({ code, computer: on });
      return result;
    });
  };

  return {
    code,
    home,
    choices,
    chosen: on?.environmentId ?? null,
    pick: (environmentId: EnvironmentId) => setPicked({ code, environmentId }),
    busy,
    error: triedCode === code ? error : null,
    /** Computers that may have the ticket already, while another one could start it. */
    mayHaveIt,
    /** Null while nothing may be started. */
    start: !busy && may === "start" ? start : null,
    /** The owner's own word for it while a computer that may have the ticket can't be asked. */
    startAnyway: !busy && may === "anyway" ? start : null,
  };
}
