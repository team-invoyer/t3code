import { HarnessWaitingError } from "@t3tools/contracts/harnessWaiting";
import type { TicketWriteResult } from "@t3tools/contracts/tickets";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { SubSessions } from "../ccd/startSession.ts";
import type { Card, SessionCard } from "../mcp/HarnessCards.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import type { OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { TicketService } from "../tickets/TicketService.ts";
import type { HarnessStateError } from "../units/jsonState.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { chatOf, suggestionPlace } from "./suggestionPlace.ts";

/** Invoyer type of a ticket an agent proposed (Harness task_drafts.rs). */
export const PROPOSED_TASK_TYPE = 3;

const failed = (detail: string) =>
  new HarnessWaitingError({ operation: "actOnCard", reason: "write-failed", detail });
const because = (error: { readonly message: string }) => failed(error.message);

/** Its own words only: the message goes out as the owner's, so nothing an agent wrote is in it. */
const firstMessage = (code: string, from: string) =>
  `${code} brainstorm\n\nThis ticket comes from a suggestion in ${from}. Begin with the brainstorm.`;

const scopeOf = ({ why, prompt }: SessionCard["proposal"]) =>
  prompt.startsWith(why) ? prompt : `${why}\n\n${prompt}`;

/**
 * The owner's Start on a suggestion, run by `HarnessCards.startSuggestion`, which lets only one
 * run at a time. `keep` stores each step before the next one, so whatever fails or stops later, a
 * ticket that was made is on its card and no second one follows.
 */
export const startSuggestion = Effect.fn("HarnessWaiting.startSuggestion")(function* (
  owner: OwnerConfirmation,
  card: SessionCard,
  store: (card: Card) => Effect.Effect<void, HarnessStateError>,
  /** The click came from where the whole brief is shown. */
  seenBrief: boolean,
): Effect.fn.Return<
  TicketWriteResult,
  HarnessWaitingError,
  TicketService | HarnessEngine | SubSessions | Effect.Services<ReturnType<typeof suggestionPlace>>
> {
  const { proposal } = card;
  if (!seenBrief && (yield* suggestionPlace(card)).startsAt === "view") {
    return yield* new HarnessWaitingError({
      operation: "actOnCard",
      reason: "stale",
      detail: "Open it first: it starts where its whole brief is shown.",
    });
  }
  const keep = (next: Card) => store(next).pipe(Effect.mapError(because));
  const engine = yield* HarnessEngine;
  const cannotStart = yield* engine.whyNoStart().pipe(Effect.mapError(because));
  if (cannotStart !== null) return yield* failed(cannotStart);

  if (proposal.place === "ticket") {
    // It starts in the chat the ticket has now, so its report arrives where the work is.
    const chat = yield* (yield* ThreadManagementService)
      .getThreadShell(yield* chatOf(card))
      .pipe(Effect.mapError(because));
    if (chat === null || chat.deletedAt !== null || chat.archivedAt !== null) {
      return yield* failed(
        `${card.ticketCode} has no open chat, and a part of a ticket starts in its chat. Open the ticket's chat, then start this.`,
      );
    }
    const threadId = yield* (yield* SubSessions)
      .startForOwner({
        parent: chat,
        title: proposal.title,
        prompt: proposal.prompt,
        repository: proposal.repository,
        key: card.id,
      })
      .pipe(Effect.mapError(because));
    yield* keep({ ...card, started: { code: card.ticketCode, threadId } });
    return { outcome: "confirmed", message: "Started.", code: card.ticketCode };
  }

  const { project } = proposal;
  if (project === null) return yield* failed("The suggestion names no Invoyer project.");
  const folder = yield* (yield* ProjectFolders)
    .folderFor(project.id)
    .pipe(Effect.mapError(because));
  if (folder === null) {
    return yield* failed(`${project.name} has no folder on this computer. Link it in Projects.`);
  }
  // Until Invoyer answers, a restart would leave it open whether the ticket was made.
  yield* keep({ ...card, unconfirmedAt: DateTime.formatIso(yield* DateTime.now) });
  const made = yield* (yield* TicketService)
    .createTask(owner, {
      projectId: project.id,
      title: proposal.title,
      type: PROPOSED_TASK_TYPE,
      scope: scopeOf(proposal),
    })
    .pipe(
      Effect.mapError(because),
      // Refused: nothing was written.
      Effect.tapError(() => keep(card)),
    );
  if (made.code === null) return made;
  const { unconfirmedAt: _unconfirmedAt, ...rest } = card;
  const withTicket = (threadId: string | null): Card => ({
    ...rest,
    started: { code: made.code!, threadId },
  });
  yield* keep(withTicket(null));
  if (made.outcome !== "confirmed") return made;
  const { threadId } = yield* engine
    .continueTicketSession({
      code: made.code,
      title: `${made.code} ${proposal.title}`,
      folder,
      firstMessage: firstMessage(made.code, card.ticketCode),
    })
    .pipe(
      Effect.mapError((error) =>
        failed(`${made.code} was created, but its chat did not open: ${error.message}`),
      ),
    );
  yield* keep(withTicket(threadId));
  return made;
});
