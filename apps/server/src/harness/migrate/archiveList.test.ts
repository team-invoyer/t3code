import { assert, describe, it } from "@effect/vitest";
import {
  HARNESS_ARCHIVE_RPC_SCOPES,
  HARNESS_ARCHIVE_WS_METHODS,
  HarnessArchiveRpcs,
} from "@t3tools/contracts/harnessArchive";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { listArchive } from "./archiveList.ts";

const seed = (count: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (let id = 1; id <= count; id++) {
      yield* sql`INSERT INTO harness_archived_sessions ${sql.insert({
        old_id: id,
        claude_session_id: `c-${id}`,
        ticket_code: id % 2 === 0 ? `ABC-${id}` : null,
        title: `Session ${id}`,
        cwd: "/work",
        state: 6,
        last_report: "x".repeat(10_000),
        created_at: `2026-12-${String(id).padStart(2, "0")}`,
        imported_at: "2026-12-19T00:00:00.000Z",
      })}`;
    }
  });

describe("old Harness archive list", () => {
  it.effect("pages archived sessions newest first", () =>
    Effect.gen(function* () {
      yield* seed(5);
      const first = yield* listArchive({ cursor: null, limit: 2 });
      assert.deepEqual(
        first.sessions.map((row) => row.oldId),
        [5, 4],
      );
      assert.equal(first.total, 5);
      assert.equal(first.nextCursor, 4);
      assert.deepEqual(first.sessions[1], {
        oldId: 4,
        ticketCode: "ABC-4",
        title: "Session 4",
        state: 6,
        createdAt: "2026-12-04",
      });

      const second = yield* listArchive({ cursor: 4, limit: 2 });
      assert.deepEqual(
        second.sessions.map((row) => row.oldId),
        [3, 2],
      );
      const last = yield* listArchive({ cursor: 2, limit: 2 });
      assert.deepEqual(
        last.sessions.map((row) => row.oldId),
        [1],
      );
      assert.equal(last.nextCursor, null);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("an empty archive is an empty page", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* listArchive({ cursor: null, limit: 50 }), {
        sessions: [],
        nextCursor: null,
        total: 0,
      });
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it("offers one read and no writes, guarded by access:read", () => {
    assert.deepEqual([...HarnessArchiveRpcs.requests.keys()], [HARNESS_ARCHIVE_WS_METHODS.list]);
    assert.deepEqual(HARNESS_ARCHIVE_RPC_SCOPES, {
      [HARNESS_ARCHIVE_WS_METHODS.list]: "access:read",
    });
  });
});
