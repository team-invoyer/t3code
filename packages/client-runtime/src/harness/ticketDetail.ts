import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type {
  HarnessTicketUnits,
  HarnessUnitColumn,
  HarnessUnitRow,
} from "@t3tools/contracts/harnessUnits";
import {
  TICKET_STAGE_SHIPPED,
  TICKET_STAGE_VERIFIED_LIVE,
  TICKET_WS_METHODS,
  TicketError,
  type TicketHandoff,
  type TicketWriteResult,
} from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type M, msg } from "gt-i18n";

import { type EnvironmentRpcInput, isLostTransportCause, requestGuarded } from "../rpc/client.ts";

const isTicketError = Schema.is(TicketError);
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);
/** Whether a merge was refused only because the pull request's checks still run. */
export function waitsForChecks(cause: Cause.Cause<unknown>): boolean {
  const error = Cause.squash(cause);
  return isTicketError(error) && error.checksRun === true;
}

/**
 * Whether a computer refuses its tickets, unlike one that could not answer. What it said before is
 * not for this device any more.
 */
export const refusesTickets = (error: unknown): boolean =>
  isAuthorizationError(error) || (isTicketError(error) && error.reason === "unauthenticated");

export type StagePartState = "done" | "current" | "blocked" | "future";
export type StageSegment = "done" | "current" | "blocked" | "empty";

export interface StagePart {
  readonly part: 1 | 2 | 3;
  readonly first: number;
  readonly last: number;
  readonly state: StagePartState;
  readonly segments: ReadonlyArray<{ readonly step: number; readonly state: StageSegment }>;
}

const PARTS = [
  { part: 1, first: 1, last: 5 },
  { part: 2, first: 6, last: 7 },
  { part: 3, first: 8, last: 12 },
] as const;

const BLOCKED = 13;
const VERIFIED_LIVE = 12;

/**
 * The 3-part bar for an Invoyer stage. Blocked (13) marks the stage it was blocked from, when
 * known; without it no part is marked current.
 */
export function stageParts(
  stage: number,
  stageBeforeBlock: number | null,
): ReadonlyArray<StagePart> {
  const blocked = stage === BLOCKED;
  const at = blocked ? stageBeforeBlock : stage;
  return PARTS.map(({ part, first, last }) => {
    const segments: Array<{ step: number; state: StageSegment }> = [];
    for (let step: number = first; step <= last; step++) {
      segments.push({
        step,
        state:
          at === null
            ? "empty"
            : step < at || (step === at && at === VERIFIED_LIVE)
              ? "done"
              : step === at
                ? blocked
                  ? "blocked"
                  : "current"
                : "empty",
      });
    }
    const state: StagePartState =
      at === null || at < first
        ? "future"
        : at > last || (at === VERIFIED_LIVE && last === VERIFIED_LIVE)
          ? "done"
          : blocked
            ? "blocked"
            : "current";
    return { part, first, last, state, segments };
  });
}

export interface ParkedQuestion {
  /** The unit that parked it, by the id of its row, or null for one from the Invoyer handoff. */
  readonly unit: string | null;
  readonly unitTitle: string | null;
  readonly question: string;
}

/** An answered question leaves `parked`, but stays in the unit's note until the unit goes on. */
const hasAsked = (unit: HarnessUnitRow) =>
  unit.parked.length > 0 || (unit.column === "parked" && unit.note.startsWith("Parked:"));

/**
 * The units' open questions. The handoff's line, which words them in its own way, counts only
 * while no unit knows of any: it is written anew some time after the answers.
 */
export function parkedQueue(
  units: HarnessTicketUnits | null,
  handoff: TicketHandoff,
): ReadonlyArray<ParkedQuestion> {
  const board = units?.units ?? [];
  return board.some(hasAsked)
    ? board.flatMap(({ id, parked, title }) =>
        parked.map((question) => ({ unit: id, unitTitle: title, question })),
      )
    : handoff.parked.map((question) => ({ unit: null, unitTitle: null, question }));
}

/** A `Label: value` paragraph of the handoff's CURRENT STATE, e.g. "Authorization". */
export function handoffField(handoff: TicketHandoff, label: string): string | null {
  const prefix = `${label.toLowerCase()}:`;
  const block = handoff.blocks.find(
    (entry) => entry.kind !== "heading" && entry.text.toLowerCase().startsWith(prefix),
  );
  const value = block?.text.slice(prefix.length).trim() ?? "";
  return value === "" ? null : value;
}

/** Posts a comment for the client. `getMessages` is the app's own, for its language. */
export const postCommentOnce =
  (getMessages: () => Promise<M>) =>
  (input: EnvironmentRpcInput<typeof TICKET_WS_METHODS.ticketsPostComment>) =>
    requestGuarded(TICKET_WS_METHODS.ticketsPostComment, input).pipe(
      // Invoyer may hold a comment whose answer was lost: called "not posted", it would go out twice.
      Effect.catchCauseIf(
        (cause) => isLostTransportCause(cause) || Cause.hasDies(cause),
        () =>
          Effect.map(
            Effect.promise(getMessages),
            (m) =>
              ({
                outcome: "not_confirmed",
                message: m(msg("No usable answer came back.")),
                code: input.code,
              }) satisfies TicketWriteResult,
          ),
      ),
    );

type SetStage = EnvironmentRpcInput<typeof TICKET_WS_METHODS.ticketsSetStage>;

/** What the owner's word that the live version is right makes of its ticket. */
export const looksRight = (code: string): SetStage => ({
  code,
  stage: TICKET_STAGE_VERIFIED_LIVE,
  from: TICKET_STAGE_SHIPPED,
});

export const setStageForSure = (input: SetStage) =>
  requestGuarded(TICKET_WS_METHODS.ticketsSetStage, input).pipe(
    // Sent again, it writes nothing twice, so what is not sure counts as not done.
    Effect.filterOrFail(
      ({ outcome }) => outcome === "confirmed",
      ({ message }) =>
        new TicketError({ operation: "setStage", reason: "unexpected", detail: message }),
    ),
  );

const PARKED = /^Parked: /u;
type UnitAtWork = Pick<HarnessUnitRow, "column" | "end" | "note">;

/**
 * Where a unit stands: one that was stopped is not done, and waits for nobody unless it left
 * questions.
 */
export const unitState = ({ column, end, note }: UnitAtWork): HarnessUnitColumn | "stopped" =>
  (end === "cancelled" || end === "interrupted") &&
  (column === "done" || (column === "parked" && !PARKED.test(note)))
    ? "stopped"
    : column;

/** What a unit's note says beyond the column or label it stands under. */
export function unitNote(unit: UnitAtWork): string | null {
  const { column, note } = unit;
  return column === "merged" || note === column || note === unitState(unit)
    ? null
    : note.replace(PARKED, "");
}
