import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";

/** The chat whose pull request it is; once that one is gone, the ticket's newest coordinator. */
export const chatToTell = Effect.fn("HarnessTickets.chatToTell")(function* (
  code: string,
  threadId: string,
) {
  const open = yield* (yield* ThreadManagementService).getThreadShell(ThreadId.make(threadId)).pipe(
    Effect.map((shell) => shell !== null && shell.archivedAt === null && shell.deletedAt == null),
    Effect.orElseSucceed(() => true),
  );
  if (open) return threadId;
  const coordinators = yield* (yield* HarnessEngine)
    .ticketCoordinators()
    .pipe(Effect.orElseSucceed(() => []));
  return coordinators.find((entry) => entry.code === code)?.threadId ?? threadId;
});
