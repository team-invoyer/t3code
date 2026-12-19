// oxlint-disable effecttsgo/node-builtin-import -- the unit id is a plain synchronous sha256 of the brief.
import * as NodeCrypto from "node:crypto";

import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../../serverActivation.ts";
import type { UnitEnd } from "./board.ts";
import { onUnitEnded } from "./Supervisor.ts";

/**
 * A `delegate_task` unit's id: its coordinator thread and brief. A queued unit's coordinator is
 * asked to delegate the same brief again, which then maps to the same unit, whatever request id
 * the retry carries; the ended task maps back the same way.
 */
export const unitIdFor = (input: {
  readonly parentThreadId: string;
  readonly title: string | null;
  readonly task: string;
}) =>
  `unit:${NodeCrypto.createHash("sha256")
    .update(JSON.stringify([input.parentThreadId, input.title, input.task]))
    .digest("hex")
    .slice(0, 32)}`;

const ENDS: ReadonlySet<string> = new Set(["completed", "failed", "cancelled", "interrupted"]);

/** The unit a domain event ends, if it ends a delegated task. */
export const endedUnit = (
  event: OrchestrationV2DomainEvent,
): {
  readonly unitId: string;
  readonly end: UnitEnd;
  readonly report: string | null;
  readonly threadId: string | null;
} | null => {
  if (event.type !== "subagent.updated") return null;
  const task = event.payload;
  if (task.origin !== "app_owned" || !ENDS.has(task.status)) return null;
  return {
    unitId: unitIdFor({ parentThreadId: task.threadId, title: task.title, task: task.prompt }),
    end: task.status as UnitEnd,
    report: task.result,
    threadId: task.childThreadId,
  };
};

/** Every delegated task that ends tells the unit board, so the folder's next unit can start. */
export const layerUnitEnds = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        const ended = endedUnit(event);
        return ended === null ? Effect.void : onUnitEnded(ended);
      }).pipe(
        Effect.catchCause((cause) => Effect.logError("Harness unit-end watch stopped", cause)),
      ),
    );
  }),
);
