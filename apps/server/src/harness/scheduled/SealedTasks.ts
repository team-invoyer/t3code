import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import {
  digestWith,
  NOT_APPROVED,
  SealError,
  SealLedger,
  SWITCHED_OFF,
  vouchesWith,
  type Entry,
} from "./sealLedger.ts";

// Ported from Harness `scheduled.rs`: a scheduled task runs only with the owner's approval of
// its exact text, sealed as a hash next to its task code. Any change to the text switches it
// off; so does a task an agent made, until the owner approves it. Built on T3's scheduled tasks.

const TASK_CODE = /^[A-Z]+-\d+(-\d+)?$/u;

/** The scheduled-task calls the seal needs; the rest of T3's service stays out of reach. */
export type TaskStore = Pick<
  ScheduledTaskService["Service"],
  "list" | "find" | "setEnabled" | "subscribeList"
>;

export class SealedTasks extends Context.Service<
  SealedTasks,
  {
    /** What the owner's approve must send back: it names the text and code they looked at. */
    readonly view: (input: {
      readonly taskId: string;
      readonly code: string;
    }) => Effect.Effect<string, SealError>;
    /** The owner's click: seals this text under the task code and switches the task on. */
    readonly approve: (input: {
      readonly taskId: string;
      readonly code: string;
      readonly seen: string;
    }) => Effect.Effect<void, SealError>;
    readonly revoke: (taskId: string) => Effect.Effect<void, SealError>;
    /** Switches off every enabled task its approval does not cover; returns their ids. */
    readonly settle: () => Effect.Effect<ReadonlyArray<string>, SealError>;
    /** For the run path: only a task whose stored text is the approved one may run. */
    readonly mayRun: (task: ScheduledTask) => Effect.Effect<boolean>;
    readonly status: (taskId: string) => Effect.Effect<Entry | null, SealError>;
  }
>()("t3/harness/scheduled/SealedTasks") {}

export const makeWith = Effect.fn("SealedTasks.make")(function* (tasks: TaskStore) {
  const ledger = yield* SealLedger;
  const engine = yield* HarnessEngine;
  const digester = yield* Digest.Digest;
  const lock = yield* Semaphore.make(1);
  const sealDigest = (task: ScheduledTask, code: string) => digestWith(digester, task, code);
  const vouches = (entry: Entry | undefined, task: ScheduledTask) =>
    vouchesWith(digester, entry, task);
  const store = (cause: { readonly message: string }) =>
    new SealError({ reason: "store", detail: cause.message });

  const find = (taskId: string) =>
    tasks.find(ScheduledTaskId.make(taskId)).pipe(
      Effect.mapError(store),
      Effect.filterOrFail(
        (task) => task !== null,
        () => new SealError({ reason: "missing", detail: `No scheduled task ${taskId}.` }),
      ),
    );
  const checkedCode = (code: string) => {
    const normalized = code.trim().toUpperCase();
    return TASK_CODE.test(normalized)
      ? Effect.succeed(normalized)
      : Effect.fail(new SealError({ reason: "badCode", detail: `"${code}" is not a task code.` }));
  };
  const setEnabled = (id: ScheduledTask["id"], enabled: boolean) =>
    tasks.setEnabled({ id, enabled }).pipe(Effect.mapError(store));

  const settle = lock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* tasks.list().pipe(Effect.mapError(store));
      const before = yield* ledger.read;
      const after: Record<string, Entry> = {};
      for (const task of current.tasks) {
        const entry = before[task.id];
        if (entry !== undefined) after[task.id] = entry;
      }
      const off: Array<ScheduledTask> = [];
      for (const task of current.tasks) {
        const entry = after[task.id];
        if (!task.enabled || (yield* vouches(entry, task))) continue;
        off.push(task);
        after[task.id] =
          entry?.digest == null
            ? { code: entry?.code ?? "", digest: null, note: entry?.note ?? NOT_APPROVED }
            : { ...entry, digest: null, note: SWITCHED_OFF };
      }
      // Written first: a task switched on again by hand finds no approval and goes off again.
      if (off.length > 0 || Object.keys(after).length !== Object.keys(before).length) {
        yield* ledger.write(after);
      }
      for (const task of off) {
        yield* setEnabled(task.id, false);
        if (before[task.id]?.digest != null) {
          yield* engine
            .notifyOwner({
              topic: `scheduled:${task.id}`,
              title: `Scheduled task switched off: ${task.title}`,
              body: SWITCHED_OFF,
              threadId: null,
            })
            .pipe(Effect.ignore);
        }
      }
      return off.map((task) => task.id as string);
    }),
  );

  // Every change to the list is checked, so an edit switches its task off at once.
  yield* tasks.subscribeList().pipe(
    Stream.runForEach(() =>
      settle.pipe(
        Effect.catch((error) => Effect.logError("Resolver seal check failed", { error })),
      ),
    ),
    Effect.catchCause((cause) => Effect.logError("Resolver seal watcher stopped", cause)),
    Effect.forkScoped,
  );

  return SealedTasks.of({
    view: Effect.fn("SealedTasks.view")(function* (input) {
      return yield* sealDigest(yield* find(input.taskId), yield* checkedCode(input.code));
    }),

    approve: Effect.fn("SealedTasks.approve")(function* (input) {
      const code = yield* checkedCode(input.code);
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const task = yield* find(input.taskId);
          const digest = yield* sealDigest(task, code);
          if (digest !== input.seen) {
            return yield* new SealError({
              reason: "stale",
              detail: "This task changed since you read it. Read it again before switching it on.",
            });
          }
          yield* ledger.write({ ...(yield* ledger.read), [task.id]: { code, digest, note: null } });
          yield* setEnabled(task.id, true);
        }),
      );
    }),

    revoke: Effect.fn("SealedTasks.revoke")(function* (taskId) {
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const all = yield* ledger.read;
          const entry = all[taskId];
          if (entry !== undefined)
            yield* ledger.write({ ...all, [taskId]: { ...entry, digest: null } });
          const task = yield* find(taskId);
          if (task.enabled) yield* setEnabled(task.id, false);
        }),
      );
    }),

    settle: Effect.fn("SealedTasks.settle")(function* () {
      return yield* settle;
    }),

    mayRun: Effect.fn("SealedTasks.mayRun")(function* (task) {
      return yield* ledger.read.pipe(
        Effect.flatMap((all) => vouches(all[task.id], task)),
        Effect.orElseSucceed(() => false),
      );
    }),

    status: Effect.fn("SealedTasks.status")(function* (taskId) {
      return (yield* ledger.read)[taskId] ?? null;
    }),
  });
});

export const layer = Layer.effect(
  SealedTasks,
  Effect.gen(function* () {
    return yield* makeWith(yield* ScheduledTaskService);
  }),
);
