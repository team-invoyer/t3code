/**
 * Harness units of one ticket (screen 02 / 07 Ticket detail): where each unit stands and the
 * questions they parked. Answers are the owner's click and go to the ticket's coordinator.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";

export const HARNESS_UNIT_WS_METHODS = {
  ticket: "harnessUnits.ticket",
  answerParked: "harnessUnits.answerParked",
} as const;

export const HARNESS_UNIT_RPC_SCOPES = {
  [HARNESS_UNIT_WS_METHODS.ticket]: AuthOrchestrationReadScope,
  // The answers reach the coordinator thread as the owner's own words.
  [HARNESS_UNIT_WS_METHODS.answerParked]: AuthAccessWriteScope,
} as const;

export const HarnessUnitColumn = Schema.Literals(["working", "parked", "done", "merged"]);
export type HarnessUnitColumn = typeof HarnessUnitColumn.Type;

export const HarnessUnitRow = Schema.Struct({
  id: Schema.String,
  /** The second one of the same name in its ticket has its number behind it: "Part two (2)". */
  title: Schema.String,
  branch: Schema.NullOr(Schema.String),
  /** The repository it works in, in a project with several. */
  repository: Schema.optionalKey(Schema.NullOr(Schema.String)),
  column: HarnessUnitColumn,
  note: Schema.String,
  /** Questions of this unit still waiting for the owner. */
  parked: Schema.Array(Schema.String),
  /** Its own chat, known once it has ended for the first time. */
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /**
   * How its last run ended: a column alone does not tell a failed one from one that is done.
   * `cancelled` and `interrupted`: it was stopped, whatever its column.
   */
  end: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["completed", "failed", "cancelled", "interrupted"])),
  ),
  /** The first line of its report, in the agent's words: plain text. Null when it wrote none. */
  report: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Its ticket has started others since this one ended. */
  past: Schema.optionalKey(Schema.Boolean),
});
export type HarnessUnitRow = typeof HarnessUnitRow.Type;

/** `coordinatorThreadId` is null while no unit of the ticket has run. */
export const HarnessTicketUnits = Schema.Struct({
  ticket: Schema.String,
  coordinatorThreadId: Schema.NullOr(Schema.String),
  units: Schema.Array(HarnessUnitRow),
});
export type HarnessTicketUnits = typeof HarnessTicketUnits.Type;

/**
 * One open question of a unit: `unit` is its row's `id`, `question` word for word one of its
 * `parked`. `unit` null: it stands only in the ticket's handoff, and nothing on the board clears.
 * `answer` null: the owner skipped it, and the coordinator decides or asks again.
 */
export const HarnessParkedAnswer = Schema.Struct({
  unit: Schema.NullOr(Schema.String),
  question: Schema.String,
  answer: Schema.NullOr(Schema.String),
});
export type HarnessParkedAnswer = typeof HarnessParkedAnswer.Type;

export const HarnessUnitErrorReason = Schema.Literals([
  "invalid",
  "no-coordinator",
  "not-delivered",
  "unexpected",
]);
export type HarnessUnitErrorReason = typeof HarnessUnitErrorReason.Type;

export class HarnessUnitError extends Schema.TaggedError<HarnessUnitError>()("HarnessUnitError", {
  operation: Schema.String,
  reason: HarnessUnitErrorReason,
  detail: Schema.String,
}) {
  override get message(): string {
    return `Units ${this.operation} failed: ${this.detail}`;
  }
}

const TicketInput = Schema.Struct({ ticket: Schema.String });

export const HarnessUnitRpcs = RpcGroup.make(
  Rpc.make(HARNESS_UNIT_WS_METHODS.ticket, {
    payload: TicketInput,
    success: HarnessTicketUnits,
    error: HarnessUnitError,
  }),
  /**
   * One message with every answer and skip. Once it is sent the questions it names clear; one that
   * was parked meanwhile stays open.
   */
  Rpc.make(HARNESS_UNIT_WS_METHODS.answerParked, {
    payload: Schema.Struct({
      ticket: Schema.String,
      answers: Schema.Array(HarnessParkedAnswer),
    }),
    success: Schema.Struct({ coordinatorThreadId: Schema.String }),
    error: HarnessUnitError,
  }),
);
