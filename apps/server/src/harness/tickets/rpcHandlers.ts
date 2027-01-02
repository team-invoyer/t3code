import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  TICKET_WS_METHODS,
  TicketError,
  TicketRpcs,
  type TicketDetail,
  type TicketSummary,
} from "@t3tools/contracts/tickets";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { BaseChanges } from "./BaseChanges.ts";
import { mergeTicketPullRequest, pullRequestHead } from "./mergePullRequest.ts";
import { mintOwnerConfirmation } from "./ownerConfirmation.ts";
import type { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import type { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import type { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import type { HarnessGate } from "../gate/HarnessGate.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import type { LiveSteps } from "../tests/LiveSteps.ts";
import type { TestStore } from "../tests/TestStore.ts";
import { withShownStage } from "./shownStage.ts";
import { TicketService, commentHtml } from "./TicketService.ts";

const unplannedRow = (ticket: TicketDetail): TicketSummary | null => ({
  code: ticket.code,
  title: ticket.title,
  stage: ticket.stage,
  stageLabel: ticket.stageLabel,
  blockedReason: ticket.blockedReason,
  project: ticket.project,
  severityLabel: null,
  dailyStatusLabel: null,
  finished: false,
  authorizationConfirmed:
    ticket.stage >= 5 && ticket.stage <= 8 && ticket.handoff.authorizationConfirmed === true,
  planned: false,
});

/**
 * Ticket RPC handlers for one connection. Owner writes mint their confirmation here, from the
 * connection's own session, after `RpcScopeAuthorization` has checked `access:write`.
 */
export const ticketRpcHandlers = (currentSession: {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) =>
  TicketRpcs.toLayer(
    Effect.gen(function* () {
      const tickets = yield* TicketService;
      const mergeContext = yield* Effect.context<
        | TicketService
        | ThreadManagementService
        | PullRequestService
        | PullRequestSyncReactor
        | HarnessEngine
        | BaseChanges
      >();
      const stageContext = yield* Effect.context<
        TestStore | LiveSteps | ThreadManagementService | HarnessGate | SqlClient.SqlClient
      >();
      const owner = Effect.fn("TicketRpcs.owner")(function* (operation: string) {
        const confirmation = mintOwnerConfirmation(currentSession);
        if (confirmation === null) {
          return yield* new TicketError({
            operation,
            reason: "owner-confirmation-required",
            detail: "Only the owner's paired device can send this.",
          });
        }
        return confirmation;
      });
      const engine = yield* HarnessEngine;
      // Today and the Part pages re-read every minute; a ticket Invoyer cannot return waits too.
      const unplanned = yield* Cache.make({
        capacity: 200,
        timeToLive: "60 seconds",
        lookup: (code: string) =>
          tickets.get(code).pipe(
            Effect.map(unplannedRow),
            Effect.catch((error) =>
              Effect.logWarning("An open session's ticket could not be read", { code, error }).pipe(
                Effect.as(null),
              ),
            ),
          ),
      });
      const todayWithOpen = Effect.fn("TicketRpcs.todayWithOpen")(function* (date: string) {
        const planned = yield* tickets.today(date);
        const coordinators = yield* engine
          .ticketCoordinators()
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Open sessions could not be listed", { error }).pipe(Effect.as([])),
            ),
          );
        const onPlan = new Set(planned.map((ticket) => ticket.code));
        const open = yield* Effect.forEach(
          coordinators.filter(({ code }) => !onPlan.has(code)),
          ({ code }) => Cache.get(unplanned, code),
          { concurrency: 4 },
        );
        return [...planned, ...open.filter((ticket) => ticket !== null)];
      });
      return TicketRpcs.of({
        [TICKET_WS_METHODS.ticketsToday]: ({ date, withOpen }) =>
          (withOpen === true ? todayWithOpen(date) : tickets.today(date)).pipe(
            Effect.flatMap(withShownStage),
            Effect.provide(stageContext),
          ),
        // The kept row follows, so the list a client refreshes next shows the same stage.
        [TICKET_WS_METHODS.ticketsGet]: ({ code }) =>
          tickets.get(code).pipe(
            Effect.tap((ticket) => Cache.set(unplanned, ticket.code, unplannedRow(ticket))),
            Effect.flatMap((ticket) => withShownStage([ticket])),
            Effect.map(([ticket]) => ticket!),
            Effect.provide(stageContext),
          ),
        [TICKET_WS_METHODS.ticketsComments]: ({ code, page }) => tickets.comments(code, page),
        [TICKET_WS_METHODS.ticketsProjects]: () => tickets.projects(),
        [TICKET_WS_METHODS.ticketsPostComment]: ({ code, text }) =>
          owner("postComment").pipe(
            Effect.flatMap((confirmation) =>
              tickets.postComment(confirmation, code, commentHtml(text)),
            ),
          ),
        [TICKET_WS_METHODS.ticketsCreateTask]: (input) =>
          owner("createTask").pipe(
            Effect.flatMap((confirmation) => tickets.createTask(confirmation, input)),
          ),
        [TICKET_WS_METHODS.ticketsCreateSubtask]: (input) =>
          owner("createSubtask").pipe(
            Effect.flatMap((confirmation) => tickets.createSubtask(confirmation, input)),
          ),
        [TICKET_WS_METHODS.ticketsAddTimeEntry]: (input) =>
          owner("addTimeEntry").pipe(
            Effect.flatMap((confirmation) => tickets.addTimeEntry(confirmation, input)),
          ),
        [TICKET_WS_METHODS.ticketsSetStage]: ({ code, stage, blockedReason, from }) =>
          owner("setStage").pipe(
            Effect.flatMap((confirmation) =>
              tickets.setStage(confirmation, code, stage, blockedReason, from),
            ),
          ),
        [TICKET_WS_METHODS.ticketsPullRequestHead]: (input) =>
          pullRequestHead(input).pipe(Effect.provide(mergeContext)),
        [TICKET_WS_METHODS.ticketsMergePullRequest]: ({ host, repository, ...input }) =>
          owner("mergePullRequest").pipe(
            Effect.flatMap((confirmation) =>
              mergeTicketPullRequest(confirmation, { ...input, in: { host, repository } }),
            ),
            Effect.provide(mergeContext),
          ),
      });
    }),
  );
