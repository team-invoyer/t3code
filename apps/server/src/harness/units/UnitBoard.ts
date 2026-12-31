import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  column,
  firstLine,
  ownReport,
  parkedQuestions,
  parksNothing,
  type Column,
  type UnitEnd,
} from "./board.ts";
import type { HarnessParkedAnswer } from "@t3tools/contracts/harnessUnits";
import { HarnessEngine, type QueuedUnit, type WaitingItem } from "./HarnessEngine.ts";
import { jsonState, type HarnessStateError } from "./jsonState.ts";

// Units of a ticket run one at a time in one folder on one branch (Harness, 2026-12-07). A unit
// asked for while another works in its folder waits here; when one ends the next starts. A unit
// in its own worktree (`start_session`, 2026-12-21) never waits and holds no folder. Parked
// questions wait until no unit of the ticket is working, then go to the owner as one item.

/** Drops entries stored as questions before `parksNothing` knew them, for every reader at once. */
const StoredParked = Schema.Array(Schema.String).pipe(
  Schema.decodeTo(
    Schema.Array(Schema.String),
    SchemaTransformation.transform<ReadonlyArray<string>, ReadonlyArray<string>>({
      decode: (parked) => parked.filter((entry) => !parksNothing(entry)),
      encode: (parked) => parked,
    }),
  ),
);

const UnitSchema = Schema.Struct({
  id: Schema.String,
  ticket: Schema.String,
  folder: Schema.String,
  title: Schema.String,
  coordinatorThreadId: Schema.String,
  brief: Schema.String,
  branch: Schema.NullOr(Schema.String),
  state: Schema.Literals(["queued", "working", "ended"]),
  end: Schema.NullOr(Schema.Literals(["completed", "failed", "cancelled", "interrupted"])),
  report: Schema.NullOr(Schema.String),
  merged: Schema.Boolean,
  parked: StoredParked,
  parkedSent: Schema.Boolean,
  /** The unit's own thread, known once its task ends; absent on units recorded before. */
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The board moved it from the queue; the coordinator's next delegate_task launches it. */
  launchPending: Schema.optionalKey(Schema.Boolean),
  /** Works in its own worktree: it runs beside the others and holds no folder. */
  worktree: Schema.optionalKey(Schema.Boolean),
  /** The repository its folder is a copy of, in a project with several. */
  repository: Schema.optionalKey(Schema.String),
  /** The id its asked name has, where the name got a number. */
  askedAs: Schema.optional(Schema.String),
  /** Questions the owner already answered; a later report repeating one does not ask again. */
  answered: Schema.optionalKey(Schema.Array(Schema.String)),
  /** When it was asked for and last ended (epoch ms); absent on units recorded before. */
  startedAt: Schema.optionalKey(Schema.Number),
  endedAt: Schema.optionalKey(Schema.Number),
});
export type UnitRecord = typeof UnitSchema.Type;
type Unit = typeof UnitSchema.Type;

/** What ending a unit did: the queued unit it starts, the parked batch it sends, the unit itself. */
interface Ended {
  readonly next: Unit | undefined;
  readonly batch: WaitingItem | null;
}
const StateSchema = Schema.Struct({ units: Schema.Array(UnitSchema) });
type State = typeof StateSchema.Type;

export interface UnitRequest extends QueuedUnit {
  readonly branch: string | null;
  readonly worktree?: boolean;
  readonly repository?: string;
  readonly askedAs?: string | undefined;
}

export interface BoardUnit {
  readonly id: string;
  readonly title: string;
  readonly branch: string | null;
  readonly repository?: string;
  readonly column: Column;
  readonly note: string;
  /** Its questions still open for the owner. */
  readonly parked: ReadonlyArray<string>;
  readonly threadId: string | null;
  readonly end: UnitEnd | null;
  /** The first line of its report. */
  readonly report: string | null;
  /** Its ticket has started others since it ended. */
  readonly past: boolean;
}

export interface TicketBoard {
  readonly ticket: string;
  readonly coordinatorThreadId: string;
  readonly units: ReadonlyArray<BoardUnit>;
}

export class UnitBoard extends Context.Service<
  UnitBoard,
  {
    /**
     * `started`: launch it now, which the board answers once per run. `queued`: the board
     * launches it when the folder is free. `running`: it already runs; launch nothing.
     */
    readonly request: (
      unit: UnitRequest,
    ) => Effect.Effect<"started" | "queued" | "running", HarnessStateError>;
    /** A unit's run is over: the next queued unit of its folder starts, parked questions batch. */
    readonly ended: (input: {
      readonly id: string;
      readonly end: UnitEnd;
      readonly report: string | null;
      readonly threadId?: string | null;
    }) => Effect.Effect<void, HarnessStateError>;
    /** `send_message` gave the ended unit's thread a new turn: it works again. */
    readonly threadResumed: (threadId: string) => Effect.Effect<void, HarnessStateError>;
    /** `archive_session` archived the unit's thread: a unit still working ends. */
    readonly threadArchived: (threadId: string) => Effect.Effect<void, HarnessStateError>;
    readonly markMerged: (id: string) => Effect.Effect<void, HarnessStateError>;
    /** The owner answered these of the ticket's questions: they leave the open list, no other does. */
    readonly answerParked: (
      ticket: string,
      answers: ReadonlyArray<ParkedAnswer>,
    ) => Effect.Effect<void, HarnessStateError>;
    readonly board: () => Effect.Effect<ReadonlyArray<TicketBoard>, HarnessStateError>;
    /** Every unit as stored, folder and thread included. */
    readonly records: () => Effect.Effect<ReadonlyArray<UnitRecord>, HarnessStateError>;
  }
>()("t3/harness/units/UnitBoard") {}

type ParkedAnswer = Pick<HarnessParkedAnswer, "unit" | "question">;

const busy = (unit: Unit) => unit.state !== "ended";
/** Units recorded before they had times are past as soon as another one stands behind them. */
const isPast = (unit: Unit, mine: ReadonlyArray<Unit>) =>
  !busy(unit) &&
  (unit.endedAt === undefined
    ? mine.at(-1) !== unit
    : mine.some(({ startedAt = 0 }) => startedAt > unit.endedAt!));
/** Whether the unit holds `folder`: a worktree unit works elsewhere and holds none. */
const holds = (unit: Unit, folder: string) => unit.folder === folder && unit.worktree !== true;

/** A ticket's parked batch notice; Waiting on you shows the ticket's parked item for it. */
export const PARKED_TOPIC = "parked:";

/** The ticket's one Waiting-on-you item, once nothing of it works and something new is parked. */
function parkedBatch(units: ReadonlyArray<Unit>, ticket: string): WaitingItem | null {
  const mine = units.filter((unit) => unit.ticket === ticket);
  if (mine.some(busy) || !mine.some((unit) => unit.parked.length > 0 && !unit.parkedSent)) {
    return null;
  }
  const questions = mine.flatMap((unit) =>
    unit.parked.map((question) => `${unit.title}: ${question}`),
  );
  return {
    topic: `${PARKED_TOPIC}${ticket}`,
    title: `${ticket}: ${questions.length} parked question${questions.length === 1 ? "" : "s"}`,
    body: questions.map((question, index) => `${index + 1}. ${question}`).join("\n"),
    threadId: mine[0]!.coordinatorThreadId,
  };
}

const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const engine = yield* HarnessEngine;
  const store = yield* jsonState("harness-units.json", StateSchema, { units: [] } as State);
  const folderOf = (folder: string) => path.resolve(folder);
  const replace = (state: State, id: string, change: (unit: Unit) => Unit): State => ({
    units: state.units.map((unit) => (unit.id === id ? change(unit) : unit)),
  });

  // Under the lock, so a unit ending and another being asked for cannot both start one.
  const settle = (state: State, ticket: string, folder: string) => {
    const next = state.units.some((unit) => holds(unit, folder) && unit.state === "working")
      ? undefined
      : state.units.find((unit) => holds(unit, folder) && unit.state === "queued");
    const started =
      next === undefined
        ? state
        : replace(state, next.id, (unit) => ({ ...unit, state: "working", launchPending: true }));
    const batch = parkedBatch(started.units, ticket);
    const sent =
      batch === null
        ? started
        : {
            units: started.units.map((unit) =>
              unit.ticket === ticket ? { ...unit, parkedSent: true } : unit,
            ),
          };
    return { next, batch, state: sent };
  };

  /** Ends a working unit under the lock with `change`, then starts what waited for it. */
  const finish = Effect.fn("UnitBoard.finish")(function* (
    pick: (units: ReadonlyArray<Unit>) => Unit | undefined,
    change: (unit: Unit) => Unit,
  ) {
    const endedAt = yield* Clock.currentTimeMillis;
    const { next, batch } = yield* store.update<Ended, never, never>((state) => {
      const unit = pick(state.units);
      if (unit === undefined || unit.state === "ended") {
        return Effect.succeed([{ next: undefined, batch: null }, state] as const);
      }
      const done = replace(state, unit.id, (entry) => ({ ...change(entry), endedAt }));
      const settled = settle(done, unit.ticket, unit.folder);
      return Effect.succeed([{ next: settled.next, batch: settled.batch }, settled.state] as const);
    });
    if (batch !== null) {
      yield* engine.notifyOwner(batch).pipe(
        Effect.catch((error) =>
          Effect.logError("Resolver parked batch not delivered", { error }).pipe(
            // Still open: the next unit end of the ticket offers the whole batch again.
            Effect.andThen(
              store.update((state) =>
                Effect.succeed([
                  undefined,
                  {
                    units: state.units.map((unit) =>
                      unit.ticket === batch.topic.slice(PARKED_TOPIC.length)
                        ? { ...unit, parkedSent: false }
                        : unit,
                    ),
                  },
                ] as const),
              ),
            ),
          ),
        ),
      );
    }
    if (next !== undefined) {
      yield* engine.launchUnit(next).pipe(
        // A unit that cannot start frees its folder for the next one instead of holding it.
        Effect.catch((error) =>
          ended({ id: next.id, end: "failed", report: `It could not start: ${error.message}` }),
        ),
      );
    }
  });

  const ended: UnitBoard["Service"]["ended"] = (input) =>
    finish(
      (units) =>
        // A follow-up turn's task (send_message) ends under its own title or brief, and in a chat
        // that is known: whatever it is called, it is no other unit's.
        units.find((unit) => input.threadId != null && unit.threadId === input.threadId) ??
        units.find((unit) => unit.id === input.id && unit.state !== "ended"),
      (entry) => {
        const parked = parkedQuestions(input.report).filter(
          (question) => !(entry.answered ?? []).includes(question),
        );
        return {
          ...entry,
          state: "ended",
          end: input.end,
          report: input.report,
          parked,
          // Only a question not already sent makes the batch go out again.
          parkedSent: entry.parkedSent && parked.every((q) => entry.parked.includes(q)),
          threadId: input.threadId ?? entry.threadId ?? null,
        };
      },
    );

  return UnitBoard.of({
    request: Effect.fn("UnitBoard.request")(function* (input) {
      const startedAt = yield* Clock.currentTimeMillis;
      return yield* store.update((state) => {
        const known = state.units.find((unit) => unit.id === input.id);
        // A retried request must not start a unit twice: only the launch the board itself
        // asked for is answered `started`.
        if (known?.state === "queued") return Effect.succeed(["queued" as const, state] as const);
        if (known?.state === "working") {
          return Effect.succeed(
            known.launchPending === true
              ? ([
                  "started" as const,
                  replace(state, known.id, (unit) => ({ ...unit, launchPending: false })),
                ] as const)
              : (["running" as const, state] as const),
          );
        }
        const folder = folderOf(input.folder);
        // Its open questions stay with it: asking again must not lose what waits on the owner.
        const carried =
          known === undefined ? null : { parked: known.parked, parkedSent: known.parkedSent };
        const status =
          input.worktree !== true && state.units.some((unit) => holds(unit, folder) && busy(unit))
            ? ("queued" as const)
            : ("started" as const);
        const unit: Unit = {
          ...input,
          ticket: input.ticket.trim().toUpperCase(),
          folder,
          state: status === "queued" ? "queued" : "working",
          end: null,
          report: null,
          merged: false,
          parked: carried?.parked ?? [],
          parkedSent: carried?.parkedSent ?? false,
          startedAt,
        };
        return Effect.succeed([
          status,
          { units: [...state.units.filter((entry) => entry.id !== input.id), unit] },
        ] as const);
      });
    }),

    ended,

    threadResumed: Effect.fn("UnitBoard.threadResumed")(function* (threadId) {
      yield* store.update((state) =>
        Effect.succeed([
          undefined,
          {
            units: state.units.map((unit) =>
              unit.threadId === threadId && unit.state === "ended"
                ? { ...unit, state: "working" as const }
                : unit,
            ),
          },
        ] as const),
      );
    }),

    // Its report and parked questions stay as they were; ending it frees its folder.
    threadArchived: Effect.fn("UnitBoard.threadArchived")(function* (threadId) {
      yield* finish(
        (units) => units.find((unit) => unit.threadId === threadId && unit.state === "working"),
        (unit) => ({ ...unit, state: "ended", end: unit.end ?? "completed" }),
      );
    }),

    markMerged: Effect.fn("UnitBoard.markMerged")(function* (id) {
      yield* store.update((state) =>
        Effect.succeed([
          undefined,
          replace(state, id, (unit) => ({ ...unit, merged: true })),
        ] as const),
      );
    }),

    answerParked: Effect.fn("UnitBoard.answerParked")(function* (ticket, answers) {
      const code = ticket.trim().toUpperCase();
      const left = yield* store.update((state) => {
        const units = state.units.map((unit) => {
          if (unit.ticket !== code) return unit;
          const answered = unit.parked.filter((parked) =>
            answers.some(({ unit: id, question }) => id === unit.id && question === parked),
          );
          if (answered.length === 0) return unit;
          const parked = unit.parked.filter((question) => !answered.includes(question));
          return {
            ...unit,
            answered: [...new Set([...(unit.answered ?? []), ...answered])],
            parked,
            parkedSent: unit.parkedSent && parked.length > 0,
          };
        });
        const open = units.some((unit) => unit.ticket === code && unit.parked.length > 0);
        return Effect.succeed([open, { units }] as const);
      });
      if (left) return;
      yield* engine
        .withdrawOwnerNotice(`${PARKED_TOPIC}${code}`)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Resolver parked notice not withdrawn", { error }),
          ),
        );
    }),

    records: Effect.fn("UnitBoard.records")(function* () {
      return (yield* store.read).units;
    }),

    board: Effect.fn("UnitBoard.board")(function* () {
      const { units } = yield* store.read;
      const tickets = [...new Set(units.map((unit) => unit.ticket))];
      return tickets.map((ticket) => {
        const mine = units.filter((unit) => unit.ticket === ticket);
        return {
          ticket,
          coordinatorThreadId: mine.at(-1)!.coordinatorThreadId,
          units: mine.map((unit) => ({
            id: unit.id,
            title: unit.title,
            branch: unit.branch,
            ...(unit.repository === undefined ? {} : { repository: unit.repository }),
            parked: unit.parked,
            threadId: unit.threadId ?? null,
            end: unit.end,
            report: firstLine(ownReport(unit.report)),
            past: isPast(unit, mine),
            ...column({
              working: unit.state === "working",
              queued: unit.state === "queued",
              end: unit.end,
              report: unit.report,
              merged: unit.merged,
            }),
          })),
        };
      });
    }),
  });
});

export const layer = Layer.effect(UnitBoard, make);
