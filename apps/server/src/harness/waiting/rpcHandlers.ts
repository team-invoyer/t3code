import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  HARNESS_WAITING_WS_METHODS,
  type HarnessCardAction,
  type HarnessOwnerCard,
  HarnessWaitingError,
  HarnessWaitingRpcs,
} from "@t3tools/contracts/harnessWaiting";
import type { TicketError } from "@t3tools/contracts/tickets";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { ChromeMirror } from "../chrome/ChromeMirror.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { SubSessions } from "../ccd/startSession.ts";
import { type Card, HarnessCards, cardDigest, isSession } from "../mcp/HarnessCards.ts";
import type { ProjectService } from "../../project/ProjectService.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import type { TicketCopies } from "../repositories/TicketCopies.ts";
import { mintOwnerConfirmation, type OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { TicketService, commentHtml } from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import type { HarnessStateError } from "../units/jsonState.ts";
import { waitingItems } from "./items.ts";
import { OwnerNotices } from "./OwnerNotices.ts";
import { PROPOSED_TASK_TYPE, startSuggestion } from "./startSuggestion.ts";
import { suggestionPlace } from "./suggestionPlace.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";

const stateError = (operation: string) => (error: HarnessStateError) =>
  new HarnessWaitingError({ operation, reason: "unexpected", detail: error.message });

const ticketError = (operation: string) => (error: TicketError) =>
  new HarnessWaitingError({ operation, reason: "write-failed", detail: error.message });

const refused = (reason: HarnessWaitingError["reason"], detail: string) =>
  new HarnessWaitingError({ operation: "actOnCard", reason, detail });
const STALE = refused("stale", "The card changed since you opened it. Read it again first.");
const GONE = refused(
  "not-found",
  "The card is gone: it was decided already, or a newer one took its place.",
);

const accept = (
  tickets: TicketService["Service"],
  owner: OwnerConfirmation,
  card: Card,
  proposal: Exclude<Card["proposal"], { readonly kind: "session" }>,
) => {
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

type CardClick = {
  readonly id: string;
  readonly action: HarnessCardAction;
  readonly seen: string;
  readonly until?: string | undefined;
  readonly seenBrief?: boolean | undefined;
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
    const chrome = yield* ChromeMirror;
    const startContext = yield* Effect.context<
      | TicketService
      | ProjectFolders
      | HarnessEngine
      | NextSteps
      | ThreadManagementService
      | SubSessions
      | TicketCopies
      | ProjectService
      | Path.Path
    >();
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
      if (card === "stale") return yield* STALE;
      // `take` finds no suggestion: those are decided by `decideSuggestion`.
      if (card === null || card.proposal.kind === "session") return yield* GONE;
      if (action === "dismiss") return null;
      const putBack = (back: Card) =>
        cards
          .restore(back)
          .pipe(
            Effect.catch((error) => Effect.logError("Resolver card not restored", { id, error })),
          );
      const result = yield* accept(tickets, confirmation, card, card.proposal).pipe(
        Effect.mapError(ticketError("actOnCard")),
        Effect.onError(() => putBack(card)),
      );
      // Unknown whether Invoyer wrote it: the card stays, marked, and the result tells the owner to check first.
      if (result.outcome === "not_confirmed") {
        yield* putBack({ ...card, unconfirmedAt: DateTime.formatIso(yield* DateTime.now) });
      }
      return result;
    });
    /** A suggestion stays in the store: its chat shows what became of it. */
    const decideSuggestion = Effect.fn("HarnessWaitingRpcs.decideSuggestion")(function* (
      confirmation: OwnerConfirmation,
      { id, action, seen, until, seenBrief }: CardClick,
    ) {
      const aside = DateTime.make(until ?? "");
      if (action === "later" && Option.isNone(aside)) {
        return yield* refused("unexpected", "Later needs the time it is put aside until.");
      }
      const decided =
        action === "accept"
          ? yield* cards
              .startSuggestion(id, seen, (card, keep) =>
                startSuggestion(confirmation, card, keep, seenBrief === true),
              )
              .pipe(
                Effect.catchTags({
                  HarnessStateError: (error) => Effect.fail(stateError("actOnCard")(error)),
                }),
              )
          : yield* cards
              .changeSuggestion(id, { seen }, (card) =>
                Option.isSome(aside) && action === "later"
                  ? { ...card, asideUntil: DateTime.formatIso(aside.value) }
                  : { ...card, status: "dismissed" },
              )
              .pipe(Effect.mapError(stateError("actOnCard")));
      if (decided === "stale") return yield* STALE;
      if (decided === "starting") {
        return yield* refused("stale", "This suggestion is being started already.");
      }
      if (decided === null) return yield* GONE;
      return "result" in decided ? decided.result : null;
    });
    return HarnessWaitingRpcs.of({
      [HARNESS_WAITING_WS_METHODS.cards]: ({ withSuggestions }) =>
        cards.list.pipe(
          Effect.map((list) => list.filter((card) => !isSession(card) || withSuggestions === true)),
          Effect.flatMap(
            Effect.forEach((card) =>
              Effect.map(
                isSession(card) && card.started === undefined
                  ? suggestionPlace(card)
                  : Effect.succeed({}),
                (place): HarnessOwnerCard => ({
                  id: card.id,
                  threadId: card.threadId,
                  ticketCode: card.ticketCode,
                  createdAt: card.createdAt,
                  unconfirmedAt: card.unconfirmedAt ?? null,
                  proposal: card.proposal,
                  ...(card.runId === undefined ? {} : { runId: card.runId }),
                  ...(card.asideUntil === undefined ? {} : { asideUntil: card.asideUntil }),
                  ...(card.started === undefined ? {} : { started: card.started }),
                  ...place,
                  seen: cardDigest(card),
                }),
              ),
            ),
          ),
          Effect.provide(startContext),
          Effect.mapError(stateError("cards")),
        ),
      [HARNESS_WAITING_WS_METHODS.actOnCard]: Effect.fn("HarnessWaitingRpcs.actOnCard")(
        function* (click) {
          const confirmation = yield* owner("actOnCard");
          const all = yield* cards.list.pipe(Effect.mapError(stateError("actOnCard")));
          const suggested = all.some(
            (card) => card.id === click.id && card.proposal.kind === "session",
          );
          if (!suggested && click.action === "later") {
            return yield* refused("unexpected", "Only a suggestion can be put aside.");
          }
          // What was begun ends, also when the client goes away: an interrupt never puts a booked
          // card back or leaves a suggestion half started.
          return yield* Effect.uninterruptible(
            suggested
              ? decideSuggestion(confirmation, click).pipe(Effect.provide(startContext))
              : decideCard(confirmation, click.id, click.action, click.seen),
          );
        },
      ),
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
        Stream.merge(notices.topics, chrome.hostChanges).pipe(
          Stream.merge(cards.changes),
          // Once on subscribing, for what changed since the client read the list. It comes last, so
          // both subscriptions are in place when the client reads again.
          Stream.merge(Stream.make("subscribed")),
          Stream.mapEffect(() => Clock.currentTimeMillis),
        ),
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
