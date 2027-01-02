// oxlint-disable effecttsgo/node-builtin-import -- the unit id is a plain synchronous sha256 of its coordinator and title.
import * as NodeCrypto from "node:crypto";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../../serverActivation.ts";
import { AccountRouter } from "../accounts/AccountRouter.ts";
import type { UnitEnd } from "./board.ts";
import type { HarnessStateError } from "./jsonState.ts";
import { onUnitEnded } from "./Supervisor.ts";
import { UnitBoard } from "./UnitBoard.ts";

/**
 * A `delegate_task` unit's id: its coordinator thread and title, or its brief when it has no
 * title. A queued unit's coordinator is asked to delegate it again under the same title, which
 * maps to the same unit however the brief is re-typed; the ended task maps back the same way.
 */
export const unitIdFor = (input: {
  readonly parentThreadId: string;
  readonly title: string | null;
  readonly task: string;
}) => {
  const title = input.title?.trim() || null;
  return `unit:${NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify(
        title === null ? [input.parentThreadId, null, input.task] : [input.parentThreadId, title],
      ),
    )
    .digest("hex")
    .slice(0, 32)}`;
};

/** The engine cuts a longer title for its chat (`subagentThreadTitle`), and the number with it. */
const CHAT_TITLE = 72;

const numbered = (name: string, count: number) => {
  const number = ` (${count})`;
  const room = CHAT_TITLE - number.length;
  return `${name.length <= room ? name : `${graphemePrefix(name, room - 3)}...`}${number}`;
};

/**
 * The unit a delegation asks for, and its name: the second one of a name in its ticket has its
 * number behind it. Asked for again while it waits or works, or before it ever came to a chat, it
 * is the same one. `title` is what its task and its chat are given.
 */
export const unitAskedFor = Effect.fn("HarnessUnits.unitAskedFor")(function* (
  board: Pick<UnitBoard["Service"], "records">,
  input: {
    readonly ticket: string;
    readonly parentThreadId: string;
    readonly title: string | undefined;
    readonly task: string;
    /** Its name while it has no title. */
    readonly name: string;
  },
): Effect.fn.Return<
  {
    readonly id: string;
    readonly name: string;
    readonly title: string | undefined;
    readonly askedAs?: string | undefined;
  },
  HarnessStateError
> {
  const { title, parentThreadId, task } = input;
  const asked = title ?? input.name;
  const id = unitIdFor({ parentThreadId, title: title ?? null, task });
  const ticket = input.ticket.trim().toUpperCase();
  const units = (yield* board.records()).filter((unit) => unit.ticket === ticket);
  const same = units.findLast(
    (unit) =>
      (unit.id === id || unit.askedAs === id) && (unit.state !== "ended" || unit.threadId == null),
  );
  if (same !== undefined) {
    const { askedAs, title: name } = same;
    return { id: same.id, name, title: same.id === id ? title : name, askedAs };
  }
  const taken = new Set(units.map((unit) => unit.title));
  if (!taken.has(asked)) return { id, name: asked, title };
  const plain = asked.replace(/ \(\d+\)$/u, "");
  let count = 2;
  while (taken.has(numbered(plain, count))) count++;
  const name = numbered(plain, count);
  return { id: unitIdFor({ parentThreadId, title: name, task }), name, title: name, askedAs: id };
});

const ENDS: ReadonlySet<string> = new Set(["completed", "failed", "cancelled", "interrupted"]);

type Task = Extract<OrchestrationV2DomainEvent, { readonly type: "subagent.updated" }>["payload"];

const unitOf = (task: Task) =>
  unitIdFor({ parentThreadId: task.threadId, title: task.title, task: task.prompt });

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
    unitId: unitOf(task),
    end: task.status as UnitEnd,
    report: task.result,
    threadId: task.childThreadId,
  };
};

/**
 * After a restart, a unit the board holds as working is checked against its coordinator's
 * delegated tasks: one that ended while the server was down ends here too, and one that was
 * never delegated again frees its folder instead of blocking it.
 */
export const reconcileWorking = Effect.fn("HarnessUnits.reconcileWorking")(function* (
  engine: Orchestrator.OrchestratorV2["Service"],
  /** Units that were working at boot; one started since is no restart's leftover. */
  atBoot: ReadonlySet<string>,
) {
  const board = yield* Effect.serviceOption(UnitBoard);
  if (Option.isNone(board)) return;
  const working = (yield* board.value.records()).filter(
    (unit) => unit.state === "working" && atBoot.has(unit.id),
  );
  for (const unit of working) {
    const { subagents } = yield* engine.getThreadRecords(ThreadId.make(unit.coordinatorThreadId), [
      "subagents",
    ]);
    const task = subagents.findLast(
      (candidate) => candidate.origin === "app_owned" && unitOf(candidate) === unit.id,
    );
    if (task !== undefined && !ENDS.has(task.status)) continue;
    yield* onUnitEnded(
      task === undefined
        ? {
            unitId: unit.id,
            end: "cancelled",
            report: "It never started: Resolver restarted before it was delegated again.",
          }
        : {
            unitId: unit.id,
            end: task.status as UnitEnd,
            report: task.result,
            threadId: task.childThreadId,
          },
    );
  }
});

/**
 * Every delegated task that ends tells the unit board, so the folder's next unit can start; an
 * archived or deleted thread gives up its account placement.
 */
export const layerUnitEnds = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const router = yield* Effect.serviceOption(AccountRouter);
    // Taken before the watch starts, so a unit delegated after boot is never mistaken for one
    // the restart cut short.
    const board = yield* Effect.serviceOption(UnitBoard);
    const atBoot = new Set(
      Option.isNone(board)
        ? []
        : (yield* board.value
            .records()
            .pipe(Effect.orElseSucceed((): ReadonlyArray<{ id: string; state: string }> => [])))
            .filter((unit) => unit.state === "working")
            .map((unit) => unit.id),
    );
    // Forked: ending a unit may launch the next, which waits for the engine to be bound.
    yield* forkParked(
      reconcileWorking(engine, atBoot).pipe(
        Effect.catchCause((cause) => Effect.logError("Resolver unit reconcile failed", cause)),
      ),
    );
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (
          (event.type === "thread.archived" || event.type === "thread.deleted") &&
          Option.isSome(router)
        ) {
          return router.value
            .dropThread(event.payload.id)
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("Resolver placement not dropped", { error }),
              ),
            );
        }
        const ended = endedUnit(event);
        return ended === null ? Effect.void : onUnitEnded(ended);
      }).pipe(
        Effect.catchCause((cause) => Effect.logError("Resolver unit-end watch stopped", cause)),
      ),
    );
  }),
);
