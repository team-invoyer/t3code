// oxlint-disable effecttsgo/node-builtin-import -- builds the old Harness fixture database.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { AccountRouter, layer as accountRouterLayer } from "../accounts/AccountRouter.ts";
import { importHarness, readOldHarness, scheduleFromCron } from "./importHarness.ts";

// Scrubbed copy of old Harness's schema (invoyer-claude migrations), fake rows only.
const OLD_SCHEMA = `
  CREATE TABLE accounts (id INTEGER PRIMARY KEY, label TEXT UNIQUE, kind INTEGER, keychain_key TEXT,
    five_hour_utilization REAL, five_hour_resets_at INTEGER, seven_day_utilization REAL,
    seven_day_resets_at INTEGER, status INTEGER, meter_updated_at INTEGER,
    created_at TEXT, updated_at TEXT, deleted_at TEXT);
  CREATE TABLE agent_sessions (id INTEGER PRIMARY KEY, account_id INTEGER, parent_session_id INTEGER,
    project_id INTEGER, claude_session_id TEXT UNIQUE, ticket_code TEXT, title TEXT, cwd TEXT,
    model TEXT, state INTEGER, pinned INTEGER, brainstorm INTEGER, last_report TEXT,
    rolled_into_id INTEGER, context_fill REAL, waiting_until INTEGER, repo_path TEXT,
    worktree_path TEXT, branch TEXT, base_branch TEXT, base_sha TEXT, chrome INTEGER,
    created_at TEXT, updated_at TEXT, deleted_at TEXT);
  CREATE TABLE session_events (id INTEGER PRIMARY KEY, session_id INTEGER, seq INTEGER, kind TEXT,
    payload TEXT, created_at TEXT, UNIQUE (session_id, seq));
  CREATE TABLE scheduled_tasks (id INTEGER PRIMARY KEY, last_session_id INTEGER, name TEXT, cron TEXT,
    prompt TEXT, cwd TEXT, model TEXT, enabled INTEGER, last_run_at TEXT, last_error TEXT,
    created_by_session_id INTEGER, changed_by_session_id INTEGER, approved_digest TEXT,
    ticket_code TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
  INSERT INTO accounts (id, label, kind, keychain_key, status) VALUES
    (1, 'main', 1, NULL, 1),
    (2, 'work', 2, 'account-2', 1),
    (3, 'spare', 2, NULL, 1),
    (4, 'gone', 2, 'account-4', 1);
  UPDATE accounts SET deleted_at = '2026-12-01' WHERE id = 4;
  INSERT INTO agent_sessions (id, account_id, claude_session_id, ticket_code, title, cwd, state,
    created_at) VALUES
    (1, 1, 'c-1', 'ABC-1', 'First', '/work/repo', 6, '2026-12-06'),
    (2, 2, 'c-2', NULL, 'Second', '/work/repo', 7, '2026-12-07');
  INSERT INTO session_events (session_id, seq, kind, payload, created_at) VALUES
    (1, 1, 'text', '{"t":"hi"}', '2026-12-06'),
    (1, 2, 'text', '{"t":"bye"}', '2026-12-06'),
    (2, 1, 'text', '{"t":"x"}', '2026-12-07');
  INSERT INTO scheduled_tasks (id, name, cron, prompt, cwd, model, enabled, ticket_code) VALUES
    (1, 'Morning sweep', '30 7 * * 1-5', 'Sweep', '/work/repo', 'opus', 1, 'ABC-1'),
    (2, 'Every quarter', '*/15 * * * *', 'Ping', '/work/repo', NULL, 1, NULL),
    (3, 'Odd cron', '0 9 1 * *', 'Monthly', '/work/repo', NULL, 0, NULL),
    (4, 'Lost project', '0 8 * * *', 'Lost', '/nowhere', NULL, 0, NULL);
`;

const TOKENS: Record<string, string> = {
  "account-2": "sk-ant-oat01-WORK-SECRET",
  "account-3": "sk-ant-oat01-SPARE-SECRET",
};
const BACKUP = "/Users/owner/Backups/t3code/INVR-595-20261219/";

const makeOldDb = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "old-harness-"));
  const path = NodePath.join(dir, "app.sqlite");
  const db = new NodeSqlite.DatabaseSync(path);
  db.exec(OLD_SCHEMA);
  db.close();
  return path;
};

/** A fake `security`: old items readable by service `invoyer-claude`, new ones stored in memory. */
const fakeSecurity = (options: { failOldKey?: string } = {}) => {
  const items = new Map<string, string>();
  const done = (code: number, stdout = "") =>
    Effect.succeed({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) => {
      const arg = (flag: string) => input.args[input.args.indexOf(flag) + 1] ?? "";
      if (input.args[0] === "find-generic-password" && arg("-s") === "invoyer-claude") {
        if (arg("-a") === options.failOldKey) return done(51);
        const token = TOKENS[arg("-a")];
        return token === undefined ? done(44) : done(0, `${token}\n`);
      }
      if (input.args[0] === "find-generic-password") {
        const token = items.get(arg("-s"));
        return token === undefined ? done(44) : done(0, `${token}\n`);
      }
      if (input.args[0] === "delete-generic-password")
        return done(items.delete(arg("-s")) ? 0 : 44);
      const line = /-s "([^"]+)" -a "harness" -w "((?:[^"\\]|\\.)*)"/.exec(input.stdin ?? "");
      if (line === null) return done(1);
      items.set(line[1]!, line[2]!.replace(/\\(.)/g, "$1"));
      return done(0);
    },
  });
  return { items, runner };
};

const logs: Array<string> = [];
const testLayer = (security: ReturnType<typeof fakeSecurity>) =>
  Layer.mergeAll(accountRouterLayer, SqlitePersistence.layerMemory).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "harness-import-test-" }),
        Layer.succeed(ProcessRunner.ProcessRunner, security.runner),
        Layer.succeed(HostProcess.Environment, { HOME: "/home/owner" }),
        Layer.effect(
          HostProcess.HomeDirectory,
          Effect.flatMap(FileSystem.FileSystem, (fs) =>
            fs.makeTempDirectoryScoped({ prefix: "harness-import-home-" }),
          ),
        ),
        Logger.layer(
          [Logger.make(({ message }) => logs.push(NodeUtil.inspect(message, { depth: null })))],
          { mergeWithExisting: false },
        ),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const seedProject = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: "project:repo",
    title: "repo",
    workspace_root: "/work/repo",
    scripts_json: "[]",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  })}`;
});

const fallbackModel = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "sonnet" };

const tableCounts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const count = (table: string) =>
    sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql(table)}`.pipe(
      Effect.map(([row]) => Number(row?.n ?? 0)),
    );
  return {
    tasks: yield* count("scheduled_tasks"),
    sessions: yield* count("harness_archived_sessions"),
    events: yield* count("harness_archived_session_events"),
    runs: yield* count("harness_import_runs"),
    accounts: (yield* (yield* AccountRouter).list()).length,
  };
});

describe("importHarness", () => {
  it("maps only crons whose meaning T3 keeps", () => {
    assert.deepEqual(scheduleFromCron("30 7 * * 1-5"), {
      type: "fixed_time",
      timeOfDay: "07:30",
      weekdays: [1, 2, 3, 4, 5],
    });
    assert.deepEqual(scheduleFromCron("0 9 * * 0,7"), {
      type: "fixed_time",
      timeOfDay: "09:00",
      weekdays: [0],
    });
    assert.deepEqual(scheduleFromCron("5 18 * * *"), { type: "fixed_time", timeOfDay: "18:05" });
    assert.deepEqual(scheduleFromCron("*/15 * * * *"), { type: "interval", everyMs: 900_000 });
    assert.equal(scheduleFromCron("*/7 * * * *"), null);
    assert.equal(scheduleFromCron("0 9 1 * *"), null);
    assert.equal(scheduleFromCron("0 9,17 * * *"), null);
    assert.equal(scheduleFromCron("0 9 * *"), null);
  });

  it.effect("a dry run counts and writes nothing", () =>
    Effect.gen(function* () {
      yield* seedProject;
      const source = yield* readOldHarness(makeOldDb());
      const before = yield* tableCounts;
      const counts = yield* importHarness({
        source,
        apply: false,
        backupPath: null,
        fallbackModel,
      });
      assert.deepEqual(yield* tableCounts, before);
      assert.equal(counts.mode, "dry-run");
      assert.deepEqual(counts.accounts, {
        tokenAccounts: 2,
        imported: 2,
        alreadyPresent: 0,
        missingToken: 0,
        skippedSignedIn: 1,
        skippedDeleted: 1,
      });
      assert.equal(counts.scheduledTasks.imported, 2);
      assert.equal(counts.scheduledTasks.unmapped.length, 2);
      assert.deepEqual(counts.sessions, { total: 2, imported: 2, alreadyPresent: 0 });
    }).pipe(Effect.provide(testLayer(fakeSecurity()))),
  );

  it.effect("a real run needs the backup folder", () =>
    Effect.gen(function* () {
      const source = yield* readOldHarness(makeOldDb());
      for (const backupPath of [null, "/tmp/somewhere", "/Users/owner/Backups/t3code/other/"]) {
        const exit = yield* Effect.exit(
          importHarness({ source, apply: true, backupPath, fallbackModel }),
        );
        assert.isTrue(Exit.isFailure(exit));
      }
      assert.equal((yield* tableCounts).runs, 0);
    }).pipe(Effect.provide(testLayer(fakeSecurity()))),
  );

  it.effect("imports each kind once; a rerun adds nothing", () => {
    const security = fakeSecurity();
    return Effect.gen(function* () {
      yield* seedProject;
      const source = yield* readOldHarness(makeOldDb());
      const first = yield* importHarness({
        source,
        apply: true,
        backupPath: BACKUP,
        fallbackModel,
      });
      assert.equal(first.accounts.imported, 2);

      const router = yield* AccountRouter;
      const accounts = yield* router.list();
      assert.deepEqual(accounts.map((account) => account.label).toSorted(), [
        "Main",
        "spare",
        "work",
      ]);
      assert.deepEqual(
        [...security.items.values()].toSorted(),
        [TOKENS["account-2"], TOKENS["account-3"]].toSorted(),
      );

      const sql = yield* SqlClient.SqlClient;
      const tasks = yield* sql<{
        task_id: string;
        title: string;
        enabled: number;
        schedule_json: string;
        model_selection_json: string;
      }>`SELECT task_id, title, enabled, schedule_json, model_selection_json FROM scheduled_tasks ORDER BY task_id`;
      assert.deepEqual(
        tasks.map((task) => [task.task_id, task.title, task.enabled]),
        [
          ["scheduled-task:harness-import-1", "ABC-1 Morning sweep", 0],
          ["scheduled-task:harness-import-2", "Every quarter", 0],
        ],
      );
      assert.equal(JSON.parse(tasks[0]!.model_selection_json).model, "opus");
      assert.equal(JSON.parse(tasks[1]!.model_selection_json).model, "sonnet");

      const counted = yield* tableCounts;
      assert.deepEqual(counted, { tasks: 2, sessions: 2, events: 3, runs: 1, accounts: 3 });
      const [run] = yield* sql<{
        backup_path: string;
      }>`SELECT backup_path FROM harness_import_runs`;
      assert.equal(run?.backup_path, BACKUP);

      const second = yield* importHarness({
        source,
        apply: true,
        backupPath: BACKUP,
        fallbackModel,
      });
      assert.equal(second.accounts.imported, 0);
      assert.equal(second.accounts.alreadyPresent, 2);
      assert.equal(second.scheduledTasks.alreadyPresent, 2);
      assert.equal(second.sessions.alreadyPresent, 2);
      assert.deepEqual(yield* tableCounts, { ...counted, runs: 2 });

      // The archive is read-only.
      const update = yield* Effect.exit(sql`UPDATE harness_archived_sessions SET title = 'x'`);
      assert.isTrue(Exit.isFailure(update));
    }).pipe(Effect.provide(testLayer(security)));
  });

  it.effect("a failure midway rolls the table writes back and takes added accounts back", () => {
    const security = fakeSecurity({ failOldKey: "account-3" });
    return Effect.gen(function* () {
      yield* seedProject;
      const source = yield* readOldHarness(makeOldDb());
      const before = yield* tableCounts;
      const exit = yield* Effect.exit(
        importHarness({ source, apply: true, backupPath: BACKUP, fallbackModel }),
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.deepEqual(yield* tableCounts, before);
      assert.equal(security.items.size, 0);
    }).pipe(Effect.provide(testLayer(security)));
  });

  it.effect("tokens never reach logs, counts or errors", () => {
    logs.length = 0;
    const security = fakeSecurity({ failOldKey: "account-3" });
    return Effect.gen(function* () {
      yield* seedProject;
      const source = yield* readOldHarness(makeOldDb());
      const dry = yield* importHarness({ source, apply: false, backupPath: null, fallbackModel });
      const failed = yield* Effect.exit(
        importHarness({ source, apply: true, backupPath: BACKUP, fallbackModel }),
      );
      const seen = [...logs, JSON.stringify(dry), NodeUtil.inspect(failed, { depth: null })].join(
        "\n",
      );
      for (const token of Object.values(TOKENS)) assert.notInclude(seen, token);
    }).pipe(Effect.provide(testLayer(security)));
  });
});
