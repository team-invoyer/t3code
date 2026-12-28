import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { HarnessReadyToArchive } from "@t3tools/contracts/harnessSessions";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { UnitBoard, type UnitRecord } from "../units/UnitBoard.ts";
import { UnitMerges } from "../units/UnitMerges.ts";

type Shell = Pick<
  OrchestrationV2ThreadShell,
  "id" | "archivedAt" | "settledAt" | "pendingRuntimeRequest" | "deletedAt"
>;

/** Finished units with a thread and no open question; merge and idleness are checked after. */
export function archiveCandidates(units: ReadonlyArray<UnitRecord>) {
  return units.filter(
    (unit): unit is UnitRecord & { readonly threadId: string } =>
      unit.state === "ended" &&
      unit.end === "completed" &&
      unit.parked.length === 0 &&
      typeof unit.threadId === "string",
  );
}

export function idle(shell: Shell): boolean {
  return (
    shell.archivedAt === null &&
    shell.deletedAt === null &&
    shell.settledAt !== null &&
    shell.pendingRuntimeRequest === null
  );
}

/** Grouped by ticket, in board order. */
export function groupReady(
  units: ReadonlyArray<UnitRecord & { readonly threadId: string }>,
): Array<HarnessReadyToArchive> {
  const groups = new Map<string, { units: Array<string>; threadIds: Array<string> }>();
  for (const unit of units) {
    const group = groups.get(unit.ticket) ?? { units: [], threadIds: [] };
    if (!group.threadIds.includes(unit.threadId)) {
      group.units.push(unit.title);
      group.threadIds.push(unit.threadId);
    }
    groups.set(unit.ticket, group);
  }
  return [...groups].map(([ticket, group]) => ({ ticket, ...group }));
}

/** Kept on the board, so a unit stays merged after its branch is deleted. */
export const markMerged = (board: UnitBoard["Service"], ids: ReadonlyArray<string>) =>
  Effect.forEach(ids, (id) => board.markMerged(id), { discard: true }).pipe(
    Effect.catch((error) => Effect.logWarning("Resolver: unit merge not recorded", { error })),
  );

export const readyToArchive = Effect.fn("HarnessSessions.readyToArchive")(function* () {
  const board = yield* UnitBoard;
  const merges = yield* UnitMerges;
  const threads = yield* ThreadManagementService;
  const candidates = archiveCandidates(yield* board.records());
  const merged = yield* Effect.filter(
    candidates,
    (unit) =>
      unit.merged || unit.branch === null
        ? Effect.succeed(unit.merged)
        : merges
            .merged(unit.folder, unit.branch)
            .pipe(Effect.tap((merged) => (merged ? markMerged(board, [unit.id]) : Effect.void))),
    { concurrency: 4 },
  );
  if (merged.length === 0) return [];
  const snapshot = yield* threads.getShellSnapshot({
    threadIds: merged.map((unit) => ThreadId.make(unit.threadId)),
  });
  const idleIds = new Set(snapshot.threads.filter(idle).map((shell) => shell.id as string));
  return groupReady(merged.filter((unit) => idleIds.has(unit.threadId)));
});
