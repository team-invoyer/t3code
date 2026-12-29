import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { WAITS_FOR_PROVIDER_CODE } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../../serverActivation.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { HarnessPush } from "./HarnessPush.ts";
import { type PushAlert, pushAlert } from "./senders.ts";

// The thread side of phone alerts: a question or permission a thread now waits on, and a failed
// run. Units, notices and stages alert where they happen (UnitBoard, the engine, update_ticket).

/** Requests nobody answers on a phone: re-auth is the app's, a dynamic tool call the client's. */
const NOT_THE_OWNERS = new Set(["auth_refresh", "dynamic_tool_call"]);

const ticketedAlert = (kind: PushAlert["kind"], shell: OrchestrationV2ThreadShell): PushAlert =>
  pushAlert(kind, { title: shell.title, ticket: ticketCodeOf(shell), threadId: shell.id });

/**
 * The alert one event raises, if any. A question a coordinating agent answers for its subagent,
 * and a delegated run's failure (its unit's end alerts instead), raise none.
 */
export const alertFor = (
  event: OrchestrationV2DomainEvent,
  shell: OrchestrationV2ThreadShell | null,
): PushAlert | null => {
  if (shell === null || shell.archivedAt !== null) return null;
  if (event.type === "runtime-request.updated") {
    const request = shell.pendingRuntimeRequest;
    if (event.payload.status !== "pending" || request?.id !== event.payload.id) return null;
    if (NOT_THE_OWNERS.has(request.kind)) return null;
    const child = shell.lineage.relationshipToParent === "subagent" || shell.delegatedFrom != null;
    if (child && request.kind === "user_input" && request.userOnly !== true) return null;
    return ticketedAlert("waiting", shell);
  }
  if (event.type === "run.updated") {
    if (event.payload.status !== "failed" || event.payload.delegatedTaskId !== undefined) {
      return null;
    }
    // It goes on by itself; the outage and the empty accounts have notices of their own.
    if (shell.lastErrorCode === WAITS_FOR_PROVIDER_CODE) return null;
    return ticketedAlert("sessionFailed", shell);
  }
  return null;
};

/** The event's key: a pending request or failed run updates again without a new wait. */
const keyOf = (event: OrchestrationV2DomainEvent): string | null =>
  event.type === "runtime-request.updated" && event.payload.status === "pending"
    ? `request:${event.payload.id}`
    : event.type === "run.updated" && event.payload.status === "failed"
      ? `run:${event.payload.id}`
      : null;

const REMEMBERED = 512;

const watch = Effect.fn("HarnessPush.watch")(function* <
  E1,
  E2 extends { readonly message: string },
>(
  events: Stream.Stream<OrchestrationV2DomainEvent, E1>,
  shellOf: (threadId: ThreadId) => Effect.Effect<OrchestrationV2ThreadShell | null, E2>,
) {
  const push = yield* HarnessPush;
  const seen = new Set<string>();
  yield* Stream.runForEach(events, (event) => {
    const key = keyOf(event);
    if (key === null || seen.has(key)) return Effect.void;
    return shellOf(event.threadId).pipe(
      Effect.flatMap((shell) => {
        const alert = alertFor(event, shell);
        if (alert === null) return Effect.void;
        seen.add(key);
        if (seen.size > REMEMBERED) seen.delete(seen.values().next().value!);
        return push.alert(alert);
      }),
      Effect.catch((error) => Effect.logWarning("Resolver push: thread unreadable", { error })),
    );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      watch(engine.streamDomainEvents, engine.getThreadShell).pipe(
        Effect.catchCause((cause) => Effect.logError("Resolver push watch stopped", cause)),
      ),
    );
  }),
);
