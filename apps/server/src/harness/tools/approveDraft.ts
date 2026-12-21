import { HarnessToolsError, type HarnessToolsErrorReason } from "@t3tools/contracts/harnessTools";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { HarnessCards } from "../mcp/HarnessCards.ts";
import type { OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { type TicketService, commentHtml } from "../tickets/TicketService.ts";

const refused = (reason: HarnessToolsErrorReason, detail: string) =>
  new HarnessToolsError({ operation: "draftsApprove", reason, detail });

const failed = (error: { readonly message: string; readonly reason?: string }) =>
  refused(
    error.reason === "invalid" || error.reason === "not-found" ? error.reason : "unexpected",
    error.message,
  );

/**
 * Posts the owner's (maybe edited) text for a draft card. The card leaves the store before the
 * post, so a second click finds nothing to post twice; a failed post puts it back, and an
 * unconfirmed one puts it back marked, so the owner's next look says to check Invoyer first.
 * Take, post and put-back run uninterruptibly: an interrupt never puts a posted draft back.
 */
export const approveDraft = Effect.fn("HarnessTools.approveDraft")(function* (
  services: {
    readonly cards: HarnessCards["Service"];
    readonly tickets: TicketService["Service"];
  },
  owner: OwnerConfirmation | null,
  input: { readonly id: string; readonly text: string; readonly seen: string },
) {
  const { cards, tickets } = services;
  if (owner === null) {
    return yield* refused(
      "owner-confirmation-required",
      "Only the owner's paired device can post.",
    );
  }
  if (input.text.trim() === "") return yield* refused("invalid", "The text is empty.");
  return yield* Effect.uninterruptible(decide(cards, tickets, owner, input));
});

const decide = Effect.fn("HarnessTools.approveDraft.decide")(function* (
  cards: HarnessCards["Service"],
  tickets: TicketService["Service"],
  owner: OwnerConfirmation,
  input: { readonly id: string; readonly text: string; readonly seen: string },
) {
  const draft = yield* cards.take(input.id, input.seen).pipe(Effect.mapError(failed));
  if (draft === "stale") {
    return yield* refused("stale", "This draft changed since you opened it. Read it again first.");
  }
  const putBack = (card: NonNullable<typeof draft>) =>
    cards
      .restore(card)
      .pipe(
        Effect.catch((error) =>
          Effect.logError("Resolver draft not restored", { id: card.id, error }),
        ),
      );
  if (draft === null || draft.proposal.kind !== "clientDraft") {
    if (draft !== null) yield* putBack(draft);
    return yield* refused("not-found", "This draft was already decided.");
  }
  const result = yield* tickets.postComment(owner, draft.ticketCode, commentHtml(input.text)).pipe(
    Effect.mapError(failed),
    Effect.onError(() => putBack(draft)),
  );
  // Unknown whether Invoyer kept it: the draft stays, marked, and the result tells the owner to check first.
  if (result.outcome === "not_confirmed") {
    yield* putBack({ ...draft, unconfirmedAt: DateTime.formatIso(yield* DateTime.now) });
  }
  return result;
});

const discardRefused = (reason: HarnessToolsErrorReason, detail: string) =>
  new HarnessToolsError({ operation: "draftsDiscard", reason, detail });

/** Drops a draft card: only the draft the owner saw, and only a draft. */
export const discardDraft = Effect.fn("HarnessTools.discardDraft")(function* (
  cards: HarnessCards["Service"],
  input: { readonly id: string; readonly seen: string },
) {
  return yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const card = yield* cards
        .take(input.id, input.seen)
        .pipe(Effect.mapError((error) => discardRefused("unexpected", error.message)));
      if (card === "stale") {
        return yield* discardRefused(
          "stale",
          "This draft changed since you opened it. Read it again first.",
        );
      }
      if (card === null)
        return yield* discardRefused("not-found", "This draft was already decided.");
      if (card.proposal.kind !== "clientDraft") {
        yield* cards
          .restore(card)
          .pipe(
            Effect.catch((error) =>
              Effect.logError("Resolver card not restored", { id: card.id, error }),
            ),
          );
        return yield* discardRefused("invalid", "That card is not a client draft.");
      }
      return {};
    }),
  );
});
