import { CommandId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { HarnessSessionRule, sessionCodeOf } from "./sessionRule.ts";

/**
 * Archives every active root session without an Invoyer task code; never deletes. Safe to run on
 * every start: archived threads are not listed, and the fixed command id makes a replay a no-op,
 * so a thread the owner unarchived stays unarchived.
 */
export const archiveCodelessThreads = Effect.fn("HarnessTickets.archiveCodelessThreads")(
  function* () {
    if (Option.isNone(yield* Effect.serviceOption(HarnessSessionRule))) return 0;
    const threads = yield* ThreadManagementService;
    const index = yield* threads.listActiveShellIndex();
    let archived = 0;
    for (const entry of index) {
      if (entry.lineage.parentThreadId !== null || entry.lineage.sideChat === true) continue;
      const shell = yield* threads.getThreadShell(entry.id);
      if (shell === null || shell.archivedAt !== null || sessionCodeOf(shell) !== null) continue;
      yield* threads.dispatch({
        type: "thread.archive",
        commandId: CommandId.make(`harness-archive-codeless:${entry.id}`),
        threadId: entry.id,
      });
      archived += 1;
    }
    if (archived > 0) yield* Effect.logInfo("Archived sessions without a task code", { archived });
    return archived;
  },
);
