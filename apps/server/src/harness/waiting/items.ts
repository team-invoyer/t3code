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

// Tokens the smoke and push gates ask the owner to click (CLAUDE.md, Gate 3 / protected push).
const SIGNOFF =
  /\b(prod-smoke-pass|smoke-pass)\s+([0-9a-z]{6,64})\b|\bpush-confirm\s+(\S+\/\S+\s+[0-9a-f]{7,40})\b/iu;

export function signoffIn(text: string): {
  readonly signoff: "smoke-pass" | "prod-smoke-pass" | "push-confirm";
  readonly token: string;
} | null {
  const match = SIGNOFF.exec(text);
  if (match === null) return null;
  if (match[3] !== undefined) return { signoff: "push-confirm", token: match[3] };
  const signoff = match[1]!.toLowerCase() === "prod-smoke-pass" ? "prod-smoke-pass" : "smoke-pass";
  return { signoff, token: match[2]! };
}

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

/** The pending question or approval text of one thread, if any asks for a sign-off. */
const signoffOf = Effect.fn("HarnessWaiting.signoffOf")(function* (threadId: string) {
  const threads = yield* ThreadManagementService;
  const id = ThreadId.make(threadId);
  const shell = yield* threads.getThreadShell(id);
  if (shell === null || shell.archivedAt !== null || shell.pendingRuntimeRequest === null) {
    return [];
  }
  const records = yield* threads.getProjectThreadRecords(
    { projectId: shell.projectId, threadId: id },
    ["runtimeRequests", "turnItems"],
    { turnItemTypes: ["user_input_request", "approval_request"] },
  );
  const pending = new Set(
    records.runtimeRequests.flatMap((request) =>
      request.status === "pending" ? [request.id] : [],
    ),
  );
  for (const item of records.turnItems) {
    if (item.type !== "user_input_request" && item.type !== "approval_request") continue;
    if (!pending.has(item.requestId)) continue;
    const text =
      item.type === "approval_request"
        ? [item.prompt, item.reason].filter(Boolean).join("\n")
        : item.questions.flatMap((question) => [question.header, question.question]).join("\n");
    const found = signoffIn(text);
    if (found !== null) {
      return [
        {
          kind: "signoff" as const,
          ...found,
          threadId,
          since: DateTime.formatIso(shell.pendingRuntimeRequest.createdAt),
        },
      ];
    }
  }
  return [];
});

/** Every server-side Waiting item; a source that fails drops out instead of failing the rest. */
export const waitingItems = Effect.fn("HarnessWaiting.items")(function* (
  threadIds: ReadonlyArray<string>,
) {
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
  const signoffs = yield* Effect.forEach(
    threadIds,
    (threadId) =>
      signoffOf(threadId).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Resolver waiting: request unreadable", { threadId, error }).pipe(
            Effect.as([]),
          ),
        ),
      ),
    { concurrency: 4 },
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
  const notices = yield* (yield* OwnerNotices)
    .list()
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning("Resolver waiting: notices unreadable", { error }).pipe(Effect.as([])),
      ),
    );
  const connected = yield* tickets.connected();
  const chromeMissing = yield* (yield* ChromeMirror).hostMissing;
  return [
    ...parkedItems(units),
    ...noticeItems(notices),
    ...signoffs.flat(),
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
