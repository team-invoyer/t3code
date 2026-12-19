import {
  HARNESS_ARCHIVE_WS_METHODS as M,
  HarnessArchiveError,
  type HarnessArchiveListInput,
  HarnessArchiveRpcs,
} from "@t3tools/contracts/harnessArchive";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** One page of the old Harness archive, newest first; the bulky report and events stay out. */
export const listArchive = Effect.fn("HarnessArchive.list")(function* (
  input: HarnessArchiveListInput,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    old_id: number;
    ticket_code: string | null;
    title: string;
    state: number;
    created_at: string | null;
  }>`
    SELECT old_id, ticket_code, title, state, CAST(created_at AS TEXT) AS created_at
    FROM harness_archived_sessions
    WHERE ${input.cursor === null ? sql`1 = 1` : sql`old_id < ${input.cursor}`}
    ORDER BY old_id DESC
    LIMIT ${input.limit + 1}
  `;
  const [count] = yield* sql<{ total: number }>`
    SELECT COUNT(*) AS total FROM harness_archived_sessions
  `;
  const page = rows.slice(0, input.limit);
  return {
    sessions: page.map((row) => ({
      oldId: Number(row.old_id),
      ticketCode: row.ticket_code,
      title: row.title,
      state: Number(row.state),
      createdAt: row.created_at,
    })),
    nextCursor: rows.length > input.limit ? Number(page.at(-1)!.old_id) : null,
    total: Number(count?.total ?? 0),
  };
});

export const harnessArchiveRpcHandlers = HarnessArchiveRpcs.toLayer(
  Effect.succeed({
    [M.list]: (input) =>
      listArchive(input).pipe(
        Effect.mapError((cause) => new HarnessArchiveError({ detail: cause.message })),
      ),
  }),
);
