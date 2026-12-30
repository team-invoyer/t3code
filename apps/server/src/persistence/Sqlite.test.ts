import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import {
  BUILD_MIGRATION_HEAD,
  checkDatabaseFile,
  migrationManifest,
  runMigrations,
} from "./Migrations.ts";
import HarnessImportArchive from "./Migrations/1001_HarnessImportArchive.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const makeRecordingSqliteClientLayer = () => {
  const opened: Array<NodeSqliteClient.SqliteClientConfig> = [];
  const layer = Layer.succeed(SqlitePersistence.SqliteClientLayer, (config) => {
    opened.push(config);
    return NodeSqliteClient.layer(config);
  });
  return { opened, layer };
};

it.effect("upgrades an existing database on a read-write worker connection", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-upgrade-" });
    const dbPath = path.join(tempDir, "state.sqlite");
    const recorded = makeRecordingSqliteClientLayer();

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* runMigrations({ toMigrationInclusive: 81 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        rows.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`
          SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN (
            'orchestration_v2_projection_nodes_parent_idx',
            'orchestration_v2_projection_nodes_provider_turn_idx',
            'orchestration_v2_projection_turn_items_provider_turn_idx'
          )
        `,
        [],
      );
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(
          Layer.provide(Layer.merge(NodeServices.layer, recorded.layer)),
        ),
      ),
    );
    expect(recorded.opened).toContainEqual(
      expect.objectContaining({
        filename: dbPath,
        readerWorker: true,
        writerWorker: true,
      }),
    );
    expect(
      recorded.opened.some(
        (config) => config.filename === dbPath && config.writerWorker === true && !config.readonly,
      ),
    ).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

const ownT3Home = Effect.fn(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  // An empty home, so no boot service installed on this machine is read.
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  yield* ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
});

const migrateTo = (toMigrationInclusive?: number) =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    yield* runMigrations({ toMigrationInclusive }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
  });

const latestRecordedMigrationId = Effect.gen(function* () {
  const { dbPath } = yield* ServerConfig.ServerConfig;
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly id: number }>`
      SELECT MAX(migration_id) AS id FROM effect_sql_migrations
    `;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  return rows[0]?.id;
});

const layerT3Home = ServerConfig.layerTest(process.cwd(), { prefix: "t3-sqlite-cli-" });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("layerCliConfig", (it) => {
  it.effect("does not migrate a T3 home a running server owns", () =>
    Effect.gen(function* () {
      const recorded = migrationManifest.at(-2)![0];
      yield* migrateTo(recorded);
      yield* ownT3Home();

      const opened = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.result,
      );

      assert.equal(yield* latestRecordedMigrationId, recorded);
      assert.equal(opened._tag, "Failure");
      if (opened._tag === "Failure") {
        assert.instanceOf(opened.failure, SqlitePersistence.ServerOwnsDatabaseError);
      }
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );

  it.effect("rejects a newer schema before changing the journal mode or clearing statistics", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* migrateTo();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${BUILD_MIGRATION_HEAD + 1}, 'FutureLayout')`;
        yield* sql`ANALYZE`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      const before = yield* fs.readFile(dbPath);
      const failure = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.flip,
      );
      assert.include(failure.message, "FutureLayout");
      assert.deepEqual(yield* fs.readFile(dbPath), before);
    }).pipe(Effect.provide(layerT3Home)),
  );

  it.effect("refuses a migration committed only in the WAL without checkpointing it", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* migrateTo();
      // Save a crash snapshot before closing the last connection checkpoints the WAL.
      const { main, wal } = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = WAL`;
        const main = yield* fs.readFile(dbPath);
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${BUILD_MIGRATION_HEAD + 1}, 'FutureInWal')`;
        return { main, wal: yield* fs.readFile(`${dbPath}-wal`) };
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      yield* fs.writeFile(dbPath, main);
      yield* fs.writeFile(`${dbPath}-wal`, wal);

      const recorded = makeRecordingSqliteClientLayer();
      const failure = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig.pipe(Layer.provide(recorded.layer))),
        Effect.flip,
      );
      assert.include(failure.message, "FutureInWal");
      expect(recorded.opened).toContainEqual(
        expect.objectContaining({ filename: dbPath, readonly: true }),
      );
      expect(recorded.opened.some((config) => !config.readonly)).toBe(false);
      assert.deepEqual(yield* fs.readFile(dbPath), main);
      assert.deepEqual(yield* fs.readFile(`${dbPath}-wal`), wal);
    }).pipe(Effect.provide(layerT3Home)),
  );

  it.effect("opens a current T3 home while a running server owns it", () =>
    Effect.gen(function* () {
      yield* migrateTo();
      yield* ownT3Home();

      yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerCliConfig));
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );
});

it.layer(NodeServices.layer)("a database that recorded 1001 in T3's table", (it) => {
  const recordedAt = "2026-12-19 08:00:00";

  const makeDatabase = Effect.fn(function* <A, E>(
    prepare: Effect.Effect<A, E, SqlClient.SqlClient>,
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dbPath = path.join(yield* fs.makeTempDirectoryScoped(), "statev2.sqlite");
    yield* prepare.pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    return dbPath;
  });

  const oldDatabaseAt = (upstreamHead: number) =>
    makeDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: upstreamHead });
        yield* HarnessImportArchive;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, created_at, name)
          VALUES (1001, ${recordedAt}, 'HarnessImportArchive')`;
        yield* sql`INSERT INTO harness_archived_sessions
          (old_id, claude_session_id, title, cwd, state, imported_at)
          VALUES (7, 'session-7', 'Archived session', '/repo', 1, ${recordedAt})`;
      }),
    );
  const oldDatabase = oldDatabaseAt(BUILD_MIGRATION_HEAD);

  const opened = <A, E>(dbPath: string, read: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    read.pipe(Effect.provide(SqlitePersistence.layerFromPath(dbPath)));

  const records = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const recordedUpstream = yield* sql<{ readonly migration_id: number; readonly name: string }>`
      SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
    `;
    return {
      upstream: recordedUpstream.map((row) => [row.migration_id, row.name] as const),
      own: yield* sql`SELECT migration_id, created_at, name FROM harness_sql_migrations`,
      archived: yield* sql`SELECT old_id, title FROM harness_archived_sessions`,
    };
  });

  const moved = {
    upstream: migrationManifest,
    own: [{ migration_id: 1001, created_at: recordedAt, name: "HarnessImportArchive" }],
    archived: [{ old_id: 7, title: "Archived session" }],
  };

  const recordedUpstreamIds = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql`SELECT migration_id FROM effect_sql_migrations WHERE migration_id >= 1001`;
  });

  it.effect("moves the fork's record when the app opens an old database", () =>
    Effect.gen(function* () {
      const dbPath = yield* oldDatabase;

      assert.deepEqual(yield* opened(dbPath, recordedUpstreamIds), []);
      assert.deepEqual(yield* opened(dbPath, records), moved);
      assert.deepEqual(yield* opened(dbPath, records), moved);
    }),
  );

  it.effect("finishes a move that was left half done", () =>
    Effect.gen(function* () {
      const dbPath = yield* oldDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE harness_sql_migrations (
          migration_id integer PRIMARY KEY NOT NULL,
          created_at datetime NOT NULL DEFAULT current_timestamp,
          name VARCHAR(255) NOT NULL
        )`;
        yield* sql`INSERT INTO harness_sql_migrations (migration_id, created_at, name)
          SELECT migration_id, created_at, name FROM effect_sql_migrations
          WHERE migration_id >= 1001`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      assert.deepEqual(yield* opened(dbPath, records), moved);
    }),
  );

  it.effect("applies T3's next change to a database that recorded 1001", () =>
    Effect.gen(function* () {
      const dbPath = yield* oldDatabaseAt(BUILD_MIGRATION_HEAD - 1);

      assert.deepEqual(yield* opened(dbPath, records), moved);
    }),
  );

  it.effect("moves the fork's record when only part of T3's list is asked for", () =>
    Effect.gen(function* () {
      const dbPath = yield* oldDatabase;

      const after = yield* Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: BUILD_MIGRATION_HEAD });
        return yield* records;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      assert.deepEqual(after, moved);
    }),
  );

  it.effect("runs a later own change when T3's list is current", () =>
    Effect.gen(function* () {
      const dbPath = yield* makeDatabase(
        runMigrations({ toMigrationInclusive: BUILD_MIGRATION_HEAD }),
      );

      const { own, archived } = yield* opened(dbPath, records);

      expect(own).toEqual([
        expect.objectContaining({ migration_id: 1001, name: "HarnessImportArchive" }),
      ]);
      assert.deepEqual(archived, []);
    }),
  );

  it.effect("runs an own change that is missing for a command line call too", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { dbPath, stateDir } = yield* ServerConfig.ServerConfig;
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* runMigrations({ toMigrationInclusive: BUILD_MIGRATION_HEAD }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
      );
      SqlitePersistence.lastSetup.migrated = false;

      const { own } = yield* records.pipe(Effect.provide(SqlitePersistence.layerCliConfig));

      assert.lengthOf(own, 1);
      assert.isTrue(SqlitePersistence.lastSetup.migrated);
    }).pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-cli-own-change-" })),
    ),
  );

  it.effect("gives a new database the same tables", () =>
    Effect.gen(function* () {
      const schema = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return {
          own: yield* sql`SELECT name, type, "notnull", dflt_value, pk
            FROM pragma_table_info('harness_sql_migrations')`,
          rest: yield* sql`SELECT type, name, sql FROM sqlite_master
            WHERE name NOT IN ('effect_sql_migrations', 'harness_sql_migrations')
            ORDER BY type, name`,
        };
      });
      const fresh = yield* opened(yield* makeDatabase(Effect.void), schema);

      assert.lengthOf(fresh.own, 3);
      assert.deepEqual(yield* opened(yield* oldDatabase, schema), fresh);
    }),
  );

  it.effect("accepts an old database read-only and writes nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dbPath = yield* oldDatabase;
      const before = yield* fs.readFile(dbPath);

      yield* checkDatabaseFile(dbPath);

      assert.deepEqual(yield* fs.readFile(dbPath), before);
    }),
  );

  it.effect.each([
    { table: "harness_sql_migrations", id: 1002, name: "Later" },
    { table: "effect_sql_migrations", id: 9999, name: "FutureLayout" },
  ])("refuses the unknown own change $id in $table and writes nothing", ({ table, id, name }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dbPath = yield* makeDatabase(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations();
          yield* sql`INSERT INTO ${sql(table)} (migration_id, name) VALUES (${id}, ${name})`;
        }),
      );
      const before = yield* fs.readFile(dbPath);

      for (const check of [checkDatabaseFile(dbPath), opened(dbPath, Effect.void)]) {
        const failure = yield* Effect.flip(check);
        assert.equal(failure._tag, "MigrationError");
        assert.include(failure.message, `does not support database migration ${id}_${name}`);
      }
      assert.deepEqual(yield* fs.readFile(dbPath), before);
    }),
  );

  it.effect("logs no unfinished start line when only the record moves", () =>
    Effect.gen(function* () {
      const linesOnOpen = Effect.fn(function* (dbPath: string) {
        const lines: Array<string> = [];
        const logger = Logger.make(({ message }) => {
          lines.push(String(message));
        });
        yield* opened(dbPath, Effect.void).pipe(
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
        );
        return lines.filter(
          (line) =>
            line === DATABASE_MIGRATIONS_STARTED_MESSAGE ||
            line === DATABASE_MIGRATIONS_FINISHED_MESSAGE,
        );
      });

      const old = yield* oldDatabase;
      assert.deepEqual(yield* linesOnOpen(old), []);
      assert.deepEqual(yield* opened(old, records), moved);

      const behind = yield* makeDatabase(
        runMigrations({ toMigrationInclusive: BUILD_MIGRATION_HEAD }),
      );
      assert.deepEqual(yield* linesOnOpen(behind), [
        DATABASE_MIGRATIONS_STARTED_MESSAGE,
        DATABASE_MIGRATIONS_FINISHED_MESSAGE,
      ]);
    }),
  );
});
