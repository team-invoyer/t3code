import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessOwnerCard } from "@t3tools/contracts/harnessWaiting";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import type { SessionCard } from "../mcp/HarnessCards.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { NextSteps } from "../steps/NextSteps.ts";

/** Moved to another account or archived since, a ticket goes on in another chat than the card's. */
export const chatOf = Effect.fn("HarnessWaiting.chatOf")(function* (card: SessionCard) {
  return ThreadId.make((yield* (yield* NextSteps).ticketChat(card.ticketCode)) ?? card.threadId);
});

/**
 * A sub-session in its chat's own repository can do nothing that chat can't, so its row starts it.
 * A new ticket sends its text to Invoyer, and another repository is new ground: those start only
 * where the owner has the whole brief before them.
 */
export const suggestionPlace = Effect.fn("HarnessWaiting.suggestionPlace")(function* (
  card: SessionCard,
): Effect.fn.Return<
  Required<Pick<HarnessOwnerCard, "startsAt">> & Pick<HarnessOwnerCard, "worksOn">,
  never,
  | NextSteps
  | ThreadManagementService
  | ProjectService.ProjectService
  | ProjectFolders
  | TicketCopies
  | Path.Path
> {
  const { place, project, repository } = card.proposal;
  const path = yield* Path.Path;
  if (place === "newTicket") {
    const folder =
      project === null
        ? null
        : yield* (yield* ProjectFolders)
            .folderFor(project.id)
            .pipe(Effect.orElseSucceed(() => null));
    return { startsAt: "view", ...(folder === null ? {} : { worksOn: path.basename(folder) }) };
  }
  const chat = yield* chatOf(card);
  if (repository !== null) {
    const copies = yield* (yield* TicketCopies)
      .names(chat)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const own = copies.length === 1 && copies[0] === repository;
    return { startsAt: own ? "row" : "view", worksOn: repository };
  }
  const folder = yield* (yield* ThreadManagementService).getThreadShell(chat).pipe(
    Effect.flatMap((shell) =>
      shell === null
        ? Effect.succeed(null)
        : Effect.flatMap(ProjectService.ProjectService, (projects) =>
            Effect.map(
              projects.getById(shell.projectId),
              (found) => Option.getOrNull(found)?.workspaceRoot ?? null,
            ),
          ),
    ),
    Effect.orElseSucceed(() => null),
  );
  return folder === null
    ? { startsAt: "view" }
    : { startsAt: "row", worksOn: path.basename(folder) };
});
