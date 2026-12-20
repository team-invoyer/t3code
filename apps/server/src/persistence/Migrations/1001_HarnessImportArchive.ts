import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Fork migrations start at 1001 so they never collide with upstream ids (upstream is frozen).
// Old Harness sessions are kept as a read-only archive, outside T3's event store.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE harness_archived_sessions (
      old_id INTEGER PRIMARY KEY,
      claude_session_id TEXT NOT NULL,
      ticket_code TEXT,
      title TEXT NOT NULL,
      cwd TEXT NOT NULL,
      model TEXT,
      state INTEGER NOT NULL,
      parent_old_id INTEGER,
      rolled_into_old_id INTEGER,
      branch TEXT,
      worktree_path TEXT,
      last_report TEXT,
      created_at,
      updated_at,
      deleted_at,
      imported_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE harness_archived_session_events (
      session_old_id INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at,
      PRIMARY KEY (session_old_id, seq)
    )
  `;
  yield* sql`
    CREATE TABLE harness_import_runs (
      run_id INTEGER PRIMARY KEY AUTOINCREMENT,
      imported_at TEXT NOT NULL,
      backup_path TEXT NOT NULL,
      counts_json TEXT NOT NULL
    )
  `;
  for (const table of [
    "harness_archived_sessions",
    "harness_archived_session_events",
    "harness_import_runs",
  ]) {
    yield* sql.unsafe(
      `CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'read-only archive'); END`,
    );
    yield* sql.unsafe(
      `CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'read-only archive'); END`,
    );
  }
});
