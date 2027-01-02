import {
  TICKET_STAGE_BLOCKED,
  type TicketError,
  type TicketHandoff,
  type TicketSummary,
} from "@t3tools/contracts/tickets";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { TicketService } from "../tickets/TicketService.ts";
import { HarnessEngine, type HarnessEngineError } from "../units/HarnessEngine.ts";
import { jsonState, type HarnessStateError } from "../units/jsonState.ts";

// Ported from Harness `queue.rs`: today's plan across projects, whether each ticket may run
// unattended and why, and starting a coordinator session for each ticked one, once a day.

/** A recorded coding start puts a ticket at stage 5 (UI approved) or 6 (In development). */
const READY_STAGES = new Set([5, 6]);
const HISTORY_HEADING = "SESSION HISTORY";
const OPEN_IN_A_CHAT = "Already open in a chat";
const NO_START = "No coding start";

export interface QueueRow {
  readonly code: string;
  readonly title: string;
  readonly project: string | null;
  readonly stage: number;
  readonly folder: string | null;
  readonly queueable: boolean;
  readonly reason: string;
}

/** The handoff's CURRENT STATE says the owner confirmed the coding start. */
export function codingStartConfirmed(handoff: TicketHandoff | null): boolean {
  if (handoff === null) return false;
  const history = handoff.blocks.findIndex(
    (block) => block.kind === "heading" && block.text.includes(HISTORY_HEADING),
  );
  const current = history === -1 ? handoff.blocks : handoff.blocks.slice(0, history);
  return current.some(
    (block) =>
      block.kind !== "heading" &&
      /^Authorization:\s*(?:\[?\s*coding-start confirmation:\s*)?confirmed\b/iu.test(block.text),
  );
}

function queueRow(
  ticket: TicketSummary,
  handoff: TicketHandoff | null,
  folder: string | null,
  open: boolean,
  cannotStart: string | null,
): QueueRow {
  const ready = READY_STAGES.has(ticket.stage) && !ticket.finished;
  const confirmed = ready && codingStartConfirmed(handoff);
  const reason = open
    ? OPEN_IN_A_CHAT
    : ticket.finished
      ? "Finished"
      : !ready && ticket.stage > Math.max(...READY_STAGES)
        ? ticket.stage === TICKET_STAGE_BLOCKED
          ? "Blocked"
          : "Past coding"
        : !confirmed
          ? NO_START
          : folder === null
            ? `${ticket.project?.name ?? "Its project"} is not linked`
            : (cannotStart ?? "Ready");
  return {
    code: ticket.code,
    title: ticket.title,
    project: ticket.project?.name ?? null,
    stage: ticket.stage,
    folder,
    queueable: !open && confirmed && folder !== null && cannotStart === null,
    reason,
  };
}

export interface Started {
  readonly code: string;
  readonly status: "started" | "skipped";
  readonly reason: string;
  readonly threadId: string | null;
}

const RunSchema = Schema.Struct({
  date: Schema.String,
  code: Schema.String,
  title: Schema.String,
  threadId: Schema.String,
});
const StateSchema = Schema.Struct({ runs: Schema.Array(RunSchema) });
type State = typeof StateSchema.Type;
export type QueueRun = typeof RunSchema.Type;

export class NightQueue extends Context.Service<
  NightQueue,
  {
    readonly rows: (
      date: string,
    ) => Effect.Effect<ReadonlyArray<QueueRow>, TicketError | HarnessEngineError>;
    /** Checks each code again, whatever the screen sent: in today's plan, queueable, not open or started today. */
    readonly start: (
      date: string,
      codes: ReadonlyArray<string>,
    ) => Effect.Effect<
      ReadonlyArray<Started>,
      TicketError | HarnessEngineError | HarnessStateError
    >;
    /** The runs of these dates, for "This morning". */
    readonly runs: (
      dates: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<QueueRun>, HarnessStateError>;
  }
>()("t3/harness/scheduled/NightQueue") {}

/** The ticket reads the queue needs. */
export type TicketReads = Pick<TicketService["Service"], "today" | "get">;

export const makeWith = Effect.fn("NightQueue.make")(function* (tickets: TicketReads) {
  const engine = yield* HarnessEngine;
  const store = yield* jsonState("harness-night-queue.json", StateSchema, { runs: [] } as State);

  const openTickets = Effect.fn("NightQueue.openTickets")(function* () {
    return new Set((yield* engine.ticketCoordinators()).map((chat) => chat.code));
  });

  const rows = Effect.fn("NightQueue.rows")(function* (date: string) {
    const planned = yield* tickets.today(date);
    const openCodes = yield* openTickets();
    const cannotStart = yield* engine.whyNoStart();
    return yield* Effect.forEach(planned, (ticket) =>
      Effect.gen(function* () {
        const open = openCodes.has(ticket.code);
        const ready = READY_STAGES.has(ticket.stage) && !ticket.finished && !open;
        // Only a ticket that could run needs its handoff and folder looked up.
        const handoff = ready ? (yield* tickets.get(ticket.code)).handoff : null;
        const folder =
          ready && ticket.project !== null ? yield* engine.projectFolder(ticket.project.id) : null;
        return queueRow(ticket, handoff, folder, open, cannotStart);
      }),
    );
  });

  return NightQueue.of({
    rows,

    start: Effect.fn("NightQueue.start")(function* (date, codes) {
      const all = yield* rows(date);
      // One start at a time, so two clicks on Start cannot start one ticket twice.
      return yield* store.update((state) =>
        Effect.gen(function* () {
          const results: Array<Started> = [];
          const runs = [...state.runs];
          const skipped = (code: string, reason: string): Started => ({
            code,
            status: "skipped",
            reason,
            threadId: null,
          });
          for (const raw of codes) {
            const code = raw.trim().toUpperCase();
            if (results.some((result) => result.code === code)) continue;
            const row = all.find((entry) => entry.code === code);
            if (row === undefined) {
              results.push(skipped(code, "It is not in today's plan."));
              continue;
            }
            if (!row.queueable || row.folder === null) {
              results.push(skipped(code, row.reason));
              continue;
            }
            const earlier = runs.find((run) => run.code === code && run.date === date);
            if (earlier !== undefined) {
              results.push(skipped(code, `Already started today as ${earlier.threadId}.`));
              continue;
            }
            // Starting the ones before it takes time, and the owner may have opened this one since.
            if ((yield* openTickets()).has(code)) {
              results.push(skipped(code, OPEN_IN_A_CHAT));
              continue;
            }
            const started = yield* engine
              .startTicketSession({
                code,
                title: `${code} ${row.title}`,
                folder: row.folder,
                unattended: true,
              })
              .pipe(Effect.result);
            if (started._tag === "Failure") {
              results.push(skipped(code, started.failure.message));
              continue;
            }
            runs.push({ date, code, title: row.title, threadId: started.success });
            results.push({
              code,
              status: "started",
              reason: "Started.",
              threadId: started.success,
            });
          }
          return [results, runs.length === state.runs.length ? state : { runs }] as const;
        }),
      );
    }),

    runs: Effect.fn("NightQueue.runs")(function* (dates) {
      return (yield* store.read).runs.filter((run) => dates.includes(run.date)).toReversed();
    }),
  });
});

export const layer = Layer.effect(
  NightQueue,
  Effect.gen(function* () {
    return yield* makeWith(yield* TicketService);
  }),
);
