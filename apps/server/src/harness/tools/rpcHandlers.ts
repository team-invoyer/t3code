import type { AuthEnvironmentScope } from "@t3tools/contracts";
import {
  HARNESS_TOOLS_WS_METHODS as M,
  HarnessToolsError,
  type HarnessToolsErrorReason,
  HarnessToolsRpcs,
  harnessTaskCode,
} from "@t3tools/contracts/harnessTools";
import * as Effect from "effect/Effect";

import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { HarnessCards } from "../mcp/HarnessCards.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { NightQueue } from "../scheduled/NightQueue.ts";
import { SealedTasks } from "../scheduled/SealedTasks.ts";
import { HarnessRuns } from "../runs/HarnessRuns.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { TicketService, commentHtml } from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import { scheduledRow } from "./scheduledRow.ts";

const REASONS: Record<string, HarnessToolsErrorReason> = {
  "not-found": "not-found",
  missing: "not-found",
  invalid: "invalid",
  badCode: "invalid",
  stale: "stale",
};

/** Every service error here carries a message; `reason` maps where the screen shows a state. */
const toToolsError =
  (operation: string) =>
  (error: { readonly message: string; readonly reason?: string }): HarnessToolsError =>
    new HarnessToolsError({
      operation,
      reason: (error.reason !== undefined ? REASONS[error.reason] : undefined) ?? "unexpected",
      detail: error.message,
    });

const invalid = (operation: string, detail: string) =>
  new HarnessToolsError({ operation, reason: "invalid", detail });

/** One connection's handlers: owner writes mint their confirmation from its session. */
export const harnessToolsRpcHandlers = (currentSession: {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) =>
  HarnessToolsRpcs.toLayer(
    Effect.gen(function* () {
      const tickets = yield* TicketService;
      const folders = yield* ProjectFolders;
      const engine = yield* HarnessEngine;
      const queue = yield* NightQueue;
      const units = yield* UnitBoard;
      const sealed = yield* SealedTasks;
      const scheduled = yield* ScheduledTaskService;
      const cards = yield* HarnessCards;
      const runs = yield* HarnessRuns;
      // Running a command on the host is the owner's click, as the other writes here are.
      const ownerOnly = (operation: string) =>
        mintOwnerConfirmation(currentSession) === null
          ? Effect.fail(
              new HarnessToolsError({
                operation,
                reason: "owner-confirmation-required",
                detail: "Only the owner's paired device can run commands.",
              }),
            )
          : Effect.void;

      const codeOf = (operation: string, raw: string) => {
        const code = harnessTaskCode(raw);
        return code === null
          ? Effect.fail(
              invalid(operation, `"${raw}" is not an Invoyer task code, such as KAS-042.`),
            )
          : Effect.succeed(code);
      };

      const preview = Effect.fn("HarnessTools.preview")(function* (raw: string) {
        const code = yield* codeOf("preview", raw);
        const ticket = yield* tickets.get(code).pipe(Effect.mapError(toToolsError("preview")));
        const folder =
          ticket.project === null
            ? null
            : yield* folders
                .folderFor(ticket.project.id)
                .pipe(Effect.mapError(toToolsError("preview")));
        return {
          code: ticket.code,
          title: ticket.title,
          stage: ticket.stage,
          stageLabel: ticket.stageLabel,
          blockedReason: ticket.blockedReason,
          project: ticket.project,
          folder,
        };
      });

      const scheduledList = Effect.fn("HarnessTools.scheduledList")(
        function* () {
          const { tasks } = yield* scheduled.list();
          return yield* Effect.forEach(tasks, (task) =>
            Effect.gen(function* () {
              const entry = yield* sealed.status(task.id);
              const seen =
                entry === null || entry.code === ""
                  ? null
                  : yield* sealed.view({ taskId: task.id, code: entry.code });
              return scheduledRow(task, entry, seen);
            }),
          );
        },
        Effect.mapError(toToolsError("scheduled")),
      );

      const approveDraft = Effect.fn("HarnessTools.approveDraft")(function* (
        id: string,
        text: string,
      ) {
        const confirmation = mintOwnerConfirmation(currentSession);
        if (confirmation === null) {
          return yield* new HarnessToolsError({
            operation: "draftsApprove",
            reason: "owner-confirmation-required",
            detail: "Only the owner's paired device can post.",
          });
        }
        if (text.trim() === "") return yield* invalid("draftsApprove", "The text is empty.");
        const failed = toToolsError("draftsApprove");
        const draft = (yield* cards.list.pipe(Effect.mapError(failed))).find(
          (card) => card.id === id,
        );
        if (draft === undefined || draft.proposal.kind !== "clientDraft") {
          return yield* new HarnessToolsError({
            operation: "draftsApprove",
            reason: "not-found",
            detail: "This draft was already decided.",
          });
        }
        const result = yield* tickets
          .postComment(confirmation, draft.ticketCode, commentHtml(text))
          .pipe(Effect.mapError(failed));
        // Taken even when not confirmed: a second click must never post it twice.
        yield* cards.take(id).pipe(Effect.mapError(failed));
        return result;
      });

      return HarnessToolsRpcs.of({
        [M.sessionPreview]: ({ code }) => preview(code),
        [M.sessionStart]: ({ code }) =>
          preview(code).pipe(
            Effect.flatMap((ticket) =>
              ticket.folder === null
                ? Effect.fail(
                    invalid("start", "This task's project has no folder. Link it in Projects."),
                  )
                : engine
                    .startTicketSession({
                      code: ticket.code,
                      title: `${ticket.code} ${ticket.title}`,
                      folder: ticket.folder,
                    })
                    .pipe(
                      Effect.map((threadId) => ({ threadId })),
                      Effect.mapError(toToolsError("start")),
                    ),
            ),
          ),

        [M.queueRows]: ({ date }) => queue.rows(date).pipe(Effect.mapError(toToolsError("queue"))),
        [M.queueStart]: ({ date, codes }) =>
          queue.start(date, codes).pipe(Effect.mapError(toToolsError("queueStart"))),
        [M.queueRuns]: ({ dates }) =>
          queue.runs(dates).pipe(Effect.mapError(toToolsError("queueRuns"))),

        [M.unitsBoard]: () => units.board().pipe(Effect.mapError(toToolsError("board"))),

        [M.scheduledList]: () => scheduledList(),
        [M.scheduledView]: (input) =>
          sealed.view(input).pipe(
            Effect.map((seen) => ({ seen })),
            Effect.mapError(toToolsError("scheduledView")),
          ),
        [M.scheduledApprove]: (input) =>
          sealed
            .approve(input)
            .pipe(Effect.as({}), Effect.mapError(toToolsError("scheduledApprove"))),
        [M.scheduledRevoke]: ({ taskId }) =>
          sealed
            .revoke(taskId)
            .pipe(Effect.as({}), Effect.mapError(toToolsError("scheduledRevoke"))),

        [M.draftsList]: () =>
          cards.list.pipe(
            Effect.map((all) =>
              all.flatMap((card) =>
                card.proposal.kind === "clientDraft"
                  ? [
                      {
                        id: card.id,
                        ticketCode: card.ticketCode,
                        threadId: card.threadId,
                        label: card.proposal.label,
                        text: card.proposal.text,
                        createdAt: card.createdAt,
                      },
                    ]
                  : [],
              ),
            ),
            Effect.mapError(toToolsError("drafts")),
          ),
        [M.draftsApprove]: ({ id, text }) => approveDraft(id, text),
        [M.draftsDiscard]: ({ id }) =>
          cards.take(id).pipe(Effect.as({}), Effect.mapError(toToolsError("draftsDiscard"))),

        [M.runList]: () => runs.list(),
        [M.runStart]: ({ id }) =>
          ownerOnly("runStart").pipe(Effect.andThen(runs.start(id)), Effect.as({})),
        [M.runStop]: ({ id }) =>
          ownerOnly("runStop").pipe(Effect.andThen(runs.stop(id)), Effect.as({})),
        [M.runLog]: ({ id }) => runs.log(id),
      });
    }),
  );
