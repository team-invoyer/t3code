import type { Computer } from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import type * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";

type Tickets = ReadonlyArray<TicketSummary>;

export interface TicketsDay {
  /** Whose list it is, or who is asked. */
  readonly computer: Computer | null;
  readonly tickets: Tickets | null;
  /** When the shown list was read, in ms. */
  readonly syncedAt: number | null;
  /** Nobody can read the plan now; the shown list is the newest one any computer gave. */
  readonly offline: boolean;
  /** Why a connected computer can't. */
  readonly failure: Cause.Cause<unknown> | null;
}

/**
 * Invoyer's plan is the same for everybody, so one computer reads it: the first connected one
 * that does not fail. The others are not asked.
 */
export function ticketsDay(
  computers: ReadonlyArray<Computer>,
  /** Not connected for longer than a launch takes. */
  away: ReadonlySet<EnvironmentId>,
  answerOf: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<Tickets, unknown>,
): TicketsDay {
  let failure: TicketsDay["failure"] = null;
  for (const computer of computers) {
    if (!computer.connected) continue;
    const answer = answerOf(computer.environmentId);
    if (AsyncResult.isFailure(answer)) {
      failure ??= answer.cause;
      continue;
    }
    const read = AsyncResult.isSuccess(answer) ? answer : null;
    return {
      computer,
      tickets: read?.value ?? null,
      syncedAt: read?.timestamp ?? null,
      offline: false,
      failure: null,
    };
  }
  let newest: {
    readonly computer: Computer;
    readonly tickets: Tickets;
    readonly at: number;
  } | null = null;
  for (const computer of computers) {
    const answer = answerOf(computer.environmentId);
    const held = AsyncResult.isFailure(answer)
      ? Option.getOrNull(answer.previousSuccess)
      : AsyncResult.isSuccess(answer)
        ? answer
        : null;
    if (held !== null && (newest === null || held.timestamp > newest.at)) {
      newest = { computer, tickets: held.value, at: held.timestamp };
    }
  }
  const connecting = computers.find(
    ({ environmentId, connected }) => !connected && !away.has(environmentId),
  );
  return {
    computer: newest?.computer ?? connecting ?? computers[0] ?? null,
    tickets: newest?.tickets ?? null,
    syncedAt: newest?.at ?? null,
    offline: connecting === undefined || newest !== null,
    failure,
  };
}
