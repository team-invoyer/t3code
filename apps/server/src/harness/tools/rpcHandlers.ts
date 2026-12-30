import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TOOLS_WS_METHODS as M,
  HarnessToolsError,
  type HarnessToolsErrorReason,
  HarnessToolsRpcs,
  harnessTaskCode,
} from "@t3tools/contracts/harnessTools";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { HarnessCards, cardDigest } from "../mcp/HarnessCards.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { NightQueue } from "../scheduled/NightQueue.ts";
import { SealedTasks } from "../scheduled/SealedTasks.ts";
import { HarnessRuns } from "../runs/HarnessRuns.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import { approveDraft, discardDraft } from "./approveDraft.ts";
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
      const threads = yield* ThreadManagementService;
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
              invalid(operation, `"${raw}" is not an Invoyer task code, such as ABC-042.`),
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
        const cannotStart = yield* engine
          .whyNoStart()
          .pipe(Effect.mapError(toToolsError("preview")));
        return {
          code: ticket.code,
          title: ticket.title,
          stage: ticket.stage,
          stageLabel: ticket.stageLabel,
          blockedReason: ticket.blockedReason,
          project: ticket.project,
          folder,
          ...(cannotStart === null ? {} : { cannotStart }),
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

      const linkedTicket = (operation: string, raw: string) =>
        preview(raw).pipe(
          Effect.flatMap(({ code, title, folder, cannotStart }) =>
            cannotStart !== undefined
              ? Effect.fail(invalid(operation, cannotStart))
              : folder === null
                ? Effect.fail(
                    invalid(operation, "This task's project has no folder. Link it in Projects."),
                  )
                : Effect.succeed({ code, title: `${code} ${title}`, folder }),
          ),
        );

      const coordinators = () =>
        engine.ticketCoordinators().pipe(Effect.mapError(toToolsError("coordinators")));

      const continueSession = Effect.fn("HarnessTools.continue")(function* (raw: string) {
        const code = yield* codeOf("continue", raw);
        const open = (yield* coordinators()).find((entry) => entry.code === code);
        if (open !== undefined) return { threadId: open.threadId, reopened: true };
        const ticket = yield* linkedTicket("continue", code);
        return yield* engine
          .continueTicketSession(ticket)
          .pipe(Effect.mapError(toToolsError("continue")));
      });

      return HarnessToolsRpcs.of({
        [M.sessionPreview]: ({ code }) => preview(code),
        [M.sessionContinue]: ({ code }) => continueSession(code),
        [M.ticketCoordinators]: () => coordinators(),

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
            Effect.map((all) => all.filter(({ proposal }) => proposal.kind === "clientDraft")),
            Effect.flatMap(
              Effect.forEach((card) =>
                threads.getThreadShell(ThreadId.make(card.threadId)).pipe(
                  Effect.orElseSucceed(() => null),
                  Effect.map((shell) =>
                    card.proposal.kind === "clientDraft"
                      ? [
                          {
                            id: card.id,
                            ticketCode: card.ticketCode,
                            threadId: card.threadId,
                            ...(shell === null ? {} : { chat: shell.title }),
                            label: card.proposal.label,
                            text: card.proposal.text,
                            createdAt: card.createdAt,
                            unconfirmedAt: card.unconfirmedAt ?? null,
                            seen: cardDigest(card),
                          },
                        ]
                      : [],
                  ),
                ),
              ),
            ),
            Effect.map((drafts) => drafts.flat()),
            Effect.mapError(toToolsError("drafts")),
          ),
        [M.draftsApprove]: (input) =>
          approveDraft({ cards, tickets }, mintOwnerConfirmation(currentSession), input),
        [M.draftsDiscard]: (input) => discardDraft(cards, input),

        [M.runList]: () => runs.list(),
        [M.runStart]: ({ id }) =>
          ownerOnly("runStart").pipe(Effect.andThen(runs.start(id)), Effect.as({})),
        [M.runStop]: ({ id }) =>
          ownerOnly("runStop").pipe(Effect.andThen(runs.stop(id)), Effect.as({})),
        [M.runLog]: ({ id }) => runs.log(id),
      });
    }),
  );
