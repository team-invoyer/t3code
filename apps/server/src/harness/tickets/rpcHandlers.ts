import type { AuthEnvironmentScope } from "@t3tools/contracts";
import { TICKET_WS_METHODS, TicketError, TicketRpcs } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";

import { mergeTicketPullRequest } from "./mergePullRequest.ts";
import { mintOwnerConfirmation } from "./ownerConfirmation.ts";
import type { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import type { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import type { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import type { HarnessEngine } from "../units/HarnessEngine.ts";
import { TicketService, commentHtml } from "./TicketService.ts";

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
      return TicketRpcs.of({
        [TICKET_WS_METHODS.ticketsToday]: ({ date }) => tickets.today(date),
        [TICKET_WS_METHODS.ticketsGet]: ({ code }) => tickets.get(code),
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
        [TICKET_WS_METHODS.ticketsSetStage]: ({ code, stage, blockedReason }) =>
          owner("setStage").pipe(
            Effect.flatMap((confirmation) =>
              tickets.setStage(confirmation, code, stage, blockedReason),
            ),
          ),
        [TICKET_WS_METHODS.ticketsMergePullRequest]: (input) =>
          owner("mergePullRequest").pipe(
            Effect.flatMap((confirmation) => mergeTicketPullRequest(confirmation, input)),
            Effect.provide(mergeContext),
          ),
      });
    }),
  );
