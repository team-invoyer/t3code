import { ThreadId } from "@t3tools/contracts";
import type { HarnessWaitingServerItem } from "@t3tools/contracts/harnessWaiting";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { ChromeMirror } from "../chrome/ChromeMirror.ts";
import { markMerged } from "../sessions/readyToArchive.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { PARKED_TOPIC, UnitBoard, type UnitRecord } from "../units/UnitBoard.ts";
import { UnitMerges } from "../units/UnitMerges.ts";
import { OwnerNotices, type OwnerNotice } from "./OwnerNotices.ts";

/** One item per ticket with open parked questions, once none of its units still works. */
export function parkedItems(units: ReadonlyArray<UnitRecord>): Array<HarnessWaitingServerItem> {
  const tickets = [...new Set(units.map((unit) => unit.ticket))];
  return tickets.flatMap((ticket) => {
    const mine = units.filter((unit) => unit.ticket === ticket);
    const parked = mine.filter((unit) => unit.parked.length > 0);
    if (parked.length === 0 || mine.some((unit) => unit.state !== "ended")) return [];
    return [
      {
        kind: "parked" as const,
        ticket,
        questions: parked.reduce((sum, unit) => sum + unit.parked.length, 0),
        units: parked.map((unit) => unit.title),
        threadId: mine.at(-1)!.coordinatorThreadId,
      },
    ];
  });
}

/** The owner's notices; a parked batch shows as its ticket's parked item instead. */
export function noticeItems(notices: ReadonlyArray<OwnerNotice>): Array<HarnessWaitingServerItem> {
  return notices
    .filter((notice) => !notice.id.startsWith(PARKED_TOPIC))
    .map((notice) => ({ kind: "notice" as const, ...notice }));
}

/** Ended units' branches, one per folder and branch, with the ticket's latest coordinator. */
export function unitBranches(units: ReadonlyArray<UnitRecord>) {
  const seen = new Map<
    string,
    { ticket: string; branch: string; folder: string; threadId: string }
  >();
  for (const unit of units) {
    if (unit.branch === null || unit.state !== "ended") continue;
    seen.set(`${unit.folder}\0${unit.branch}`, {
      ticket: unit.ticket,
      branch: unit.branch,
      folder: unit.folder,
      threadId: unit.coordinatorThreadId,
    });
  }
  return [...seen.values()];
}

/**
 * The notices still worth reading. One about a chat is over once the owner wrote there or it
 * started a new turn, and with the chat itself; it is taken back so it never comes up again. A
 * parked batch ends with its answers instead.
 */
export const openNotices = Effect.fn("HarnessWaiting.openNotices")(function* () {
  const notices = yield* OwnerNotices;
  const threads = yield* ThreadManagementService;
  const all = yield* notices.list();
  return yield* Effect.filter(
    all,
    Effect.fnUntraced(function* (notice) {
      if (notice.threadId === null || notice.id.startsWith(PARKED_TOPIC)) return true;
      const shell = yield* threads.getThreadShell(ThreadId.make(notice.threadId));
      const since = Date.parse(notice.since);
      const over =
        shell === null ||
        shell.archivedAt !== null ||
        shell.deletedAt !== null ||
        [shell.latestRunRequestedAt, shell.latestUserAuthoredMessageAt].some(
          (at) => at != null && DateTime.toEpochMillis(at) > since,
        );
      if (over) yield* notices.withdraw(notice.id);
      return !over;
    }),
  );
});

/** Every server-side Waiting item; a source that fails drops out instead of failing the rest. */
export const waitingItems = Effect.fn("HarnessWaiting.items")(function* () {
  const board = yield* UnitBoard;
  const merges = yield* UnitMerges;
  const tickets = yield* TicketService;
  const units = yield* board
    .records()
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Resolver waiting: unit board unreadable", { error }).pipe(Effect.as([])),
      ),
    );
  const merged = yield* Effect.filter(
    unitBranches(units),
    (entry) => merges.merged(entry.folder, entry.branch),
    { concurrency: 4 },
  );
  yield* markMerged(
    board,
    units
      .filter(
        (unit) =>
          unit.state === "ended" &&
          !unit.merged &&
          merged.some((entry) => entry.folder === unit.folder && entry.branch === unit.branch),
      )
      .map((unit) => unit.id),
  );
  const notices = yield* openNotices().pipe(
    Effect.catch((error) =>
      Effect.logWarning("Resolver waiting: notices unreadable", { error }).pipe(Effect.as([])),
    ),
  );
  const connected = yield* tickets.connected();
  const chromeMissing = yield* (yield* ChromeMirror).hostMissing;
  return [
    ...parkedItems(units),
    ...noticeItems(notices),
    ...(connected ? [] : [{ kind: "invoyerDisconnected" as const }]),
    ...(chromeMissing ? [{ kind: "chromeDisconnected" as const }] : []),
    ...merged.map(({ ticket, branch, threadId }): HarnessWaitingServerItem => ({
      kind: "mergedBranch",
      ticket,
      branch,
      threadId,
    })),
  ];
});
