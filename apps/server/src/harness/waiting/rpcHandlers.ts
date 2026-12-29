import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  HARNESS_WAITING_WS_METHODS,
  type HarnessCardAction,
  HarnessWaitingError,
  HarnessWaitingRpcs,
} from "@t3tools/contracts/harnessWaiting";
import type { TicketError } from "@t3tools/contracts/tickets";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { HarnessGate } from "../gate/HarnessGate.ts";
import { type Card, HarnessCards, cardDigest } from "../mcp/HarnessCards.ts";
import { mintOwnerConfirmation, type OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { TicketService, commentHtml } from "../tickets/TicketService.ts";
import type { HarnessStateError } from "../units/jsonState.ts";
import { waitingItems } from "./items.ts";
import { OwnerNotices } from "./OwnerNotices.ts";

// Invoyer type of a task an agent proposed (Harness task_drafts.rs).
const PROPOSED_TASK_TYPE = 3;

const stateError = (operation: string) => (error: HarnessStateError) =>
  new HarnessWaitingError({ operation, reason: "unexpected", detail: error.message });

const ticketError = (operation: string) => (error: TicketError) =>
  new HarnessWaitingError({ operation, reason: "write-failed", detail: error.message });

const accept = (tickets: TicketService["Service"], owner: OwnerConfirmation, card: Card) => {
  const proposal = card.proposal;
  switch (proposal.kind) {
    case "timeEntry":
      return tickets.addTimeEntry(owner, {
        code: card.ticketCode,
        hours: proposal.hours,
        description: proposal.description,
      });
    case "clientDraft":
      return tickets.postComment(owner, card.ticketCode, commentHtml(proposal.text));
    case "task":
      return proposal.parentCode === null
        ? tickets.createTask(owner, {
            projectId: proposal.project.id,
            title: proposal.title,
            type: PROPOSED_TASK_TYPE,
            scope: proposal.description,
          })
        : tickets.createSubtask(owner, {
            parentCode: proposal.parentCode,
            title: proposal.title,
            type: PROPOSED_TASK_TYPE,
            scope: proposal.description,
          });
  }
};

/**
 * Waiting-on-you handlers for one connection. A card leaves the store before its write, so a
 * second click finds nothing to book twice; a failed or unconfirmed write puts it back, unless it
 * failed and a newer time entry took its place.
 */
export const makeHarnessWaitingHandlers = Effect.fn("HarnessWaitingRpcs.make")(
  function* (currentSession: {
    readonly sessionId: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  }) {
    const cards = yield* HarnessCards;
    const tickets = yield* TicketService;
    const gate = yield* HarnessGate;
    const notices = yield* OwnerNotices;
    const nextSteps = yield* NextSteps;
    const owner = Effect.fn("HarnessWaitingRpcs.owner")(function* (operation: string) {
      const confirmation = mintOwnerConfirmation(currentSession);
      if (confirmation === null) {
        return yield* new HarnessWaitingError({
          operation,
          reason: "owner-confirmation-required",
          detail: "Only the owner's paired device can send this.",
        });
      }
      return confirmation;
    });
    const decideCard = Effect.fn("HarnessWaitingRpcs.decideCard")(function* (
      confirmation: OwnerConfirmation,
      id: string,
      action: HarnessCardAction,
      seen: string,
    ) {
      const card = yield* cards.take(id, seen).pipe(Effect.mapError(stateError("actOnCard")));
      if (card === "stale") {
        return yield* new HarnessWaitingError({
          operation: "actOnCard",
          reason: "stale",
          detail: "The card changed since you opened it. Read it again first.",
        });
      }
      if (card === null) {
        return yield* new HarnessWaitingError({
          operation: "actOnCard",
          reason: "not-found",
          detail: "The card is gone: it was decided already, or a newer one took its place.",
        });
      }
      if (action === "dismiss") return null;
      const putBack = (back: Card) =>
        cards
          .restore(back)
          .pipe(
            Effect.catch((error) => Effect.logError("Resolver card not restored", { id, error })),
          );
      const result = yield* accept(tickets, confirmation, card).pipe(
        Effect.mapError(ticketError("actOnCard")),
        Effect.onError(() => putBack(card)),
      );
      // Unknown whether Invoyer wrote it: the card stays, marked, and the result tells the owner to check first.
      if (result.outcome === "not_confirmed") {
        yield* putBack({ ...card, unconfirmedAt: DateTime.formatIso(yield* DateTime.now) });
      }
      return result;
    });
    return HarnessWaitingRpcs.of({
      [HARNESS_WAITING_WS_METHODS.cards]: () =>
        cards.list.pipe(
          Effect.map((list) =>
            list.map((card) => ({
              id: card.id,
              threadId: card.threadId,
              ticketCode: card.ticketCode,
              createdAt: card.createdAt,
              unconfirmedAt: card.unconfirmedAt ?? null,
              proposal: card.proposal,
              seen: cardDigest(card),
            })),
          ),
          Effect.mapError(stateError("cards")),
        ),
      [HARNESS_WAITING_WS_METHODS.actOnCard]: Effect.fn("HarnessWaitingRpcs.actOnCard")(function* ({
        id,
        action,
        seen,
      }) {
        const confirmation = yield* owner("actOnCard");
        // Take, write and put-back run uninterruptibly: an interrupt never puts a booked card back.
        return yield* Effect.uninterruptible(decideCard(confirmation, id, action, seen));
      }),
      [HARNESS_WAITING_WS_METHODS.settingsCards]: () => gate.settingsCards(),
      [HARNESS_WAITING_WS_METHODS.approveSettings]: ({ folder, seen }) =>
        owner("approveSettings").pipe(
          Effect.flatMap(() => gate.approveSettings(folder, seen)),
          // The chats it held up can go on.
          Effect.tap(nextSteps.refresh),
          Effect.mapError((error) =>
            error._tag === "HarnessWaitingError"
              ? error
              : new HarnessWaitingError({
                  operation: "approveSettings",
                  reason: "unexpected",
                  detail: error.message,
                }),
          ),
        ),
      [HARNESS_WAITING_WS_METHODS.items]: () => waitingItems(),
      [HARNESS_WAITING_WS_METHODS.itemsChanged]: () =>
        notices.topics.pipe(Stream.mapEffect(() => Clock.currentTimeMillis)),
      [HARNESS_WAITING_WS_METHODS.dismissNotice]: ({ id }) =>
        owner("dismissNotice").pipe(
          Effect.andThen(notices.withdraw(id).pipe(Effect.mapError(stateError("dismissNotice")))),
        ),
      [HARNESS_WAITING_WS_METHODS.gateLog]: () =>
        gate.snapshot().pipe(Effect.map((snapshot) => snapshot.log)),
    });
  },
);

export const harnessWaitingRpcHandlers = (
  currentSession: Parameters<typeof makeHarnessWaitingHandlers>[0],
) => HarnessWaitingRpcs.toLayer(makeHarnessWaitingHandlers(currentSession));
