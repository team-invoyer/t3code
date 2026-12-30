import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadShells } from "~/state/threads";

import { ticketDetailQuery } from "../ticket/ticketDetailData";

const followedTicketFamily = Atom.family((key: string) => {
  const [environmentId, threadId, code] = JSON.parse(key) as [EnvironmentId, ThreadId, string];
  const ticket = ticketDetailQuery({ environmentId, input: { code } });
  const endedRun = Atom.make((get) => {
    const shell = get(environmentThreadShells.quietThreadShellAtom({ environmentId, threadId }));
    return shell?.latestRun?.completedAt ? shell.latestRun.runId : null;
  });
  // The run that had ended when the newest request went out. Kept outside the node, so a session
  // that was hidden when its turn ended catches up once it is back.
  let askedAfter: RunId | null = null;
  return Atom.make((get) => {
    const first = get.once(ticket);
    let open = first.waiting;
    let mounted = true;
    if (Option.isNone(AsyncResult.value(first))) askedAfter = get.once(endedRun);
    const ask = () => {
      if (!open && document.visibilityState === "visible") get.refresh(ticket);
    };
    const askAfterTurn = () => {
      const run = get.once(endedRun);
      if (run !== null && run !== askedAfter) ask();
    };
    get.subscribe(ticket, (result) => {
      const wasOpen = open;
      open = result.waiting;
      if (open && !wasOpen) askedAfter = get.once(endedRun);
      get.setSelf(result);
      if (wasOpen && !open) askAfterTurn();
    });
    get.subscribe(endedRun, askAfterTurn);
    window.addEventListener("focus", ask);
    document.addEventListener("visibilitychange", ask);
    get.addFinalizer(() => {
      mounted = false;
      window.removeEventListener("focus", ask);
      document.removeEventListener("visibilitychange", ask);
    });
    // Deferred out of the build, which runs while React renders.
    get.registry.schedulerAsync.makeDispatcher().scheduleTask(() => {
      if (mounted) askAfterTurn();
    }, 0);
    return first;
  }).pipe(Atom.withLabel(`harness-followed-ticket:${key}`));
});

/**
 * The ticket of a session on screen, asked again when a turn ends and when the window gets focus,
 * one request at a time and never on a timer. A hidden session reads `ticketDetailQuery` instead.
 */
export const followedTicketAtom = (thread: ScopedThreadRef, code: string) =>
  followedTicketFamily(JSON.stringify([thread.environmentId, thread.threadId, code]));
