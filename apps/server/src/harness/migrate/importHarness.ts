import * as NodeSqlite from "node:sqlite";

import {
  ModelSelection,
  type ModelSelection as ModelSelectionType,
} from "@t3tools/contracts/modelSelection";
import type { ScheduledTaskUpsertSchedule } from "@t3tools/contracts/scheduledTask";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProcessRunner from "../../processRunner.ts";
import { AccountRouter } from "../accounts/AccountRouter.ts";

// One-shot import from old Harness (invoyer-claude): token accounts, scheduled tasks (switched
// off until the owner seals them) and sessions into a read-only archive. It reads a copy of the
// old app.sqlite, never the live one; tokens pass from the old Keychain item to the accounts API
// and are never printed, logged or written to a file.

const OLD_KEYCHAIN_SERVICE = "invoyer-claude";
const TOKEN_KIND = 2;
const BACKUP_DIR = /^\/.+\/Backups\/[^/]+\/INVR-595-\d{4}-?\d{2}-?\d{2}\/?$/u;
// `security` exits 44 when the item does not exist.
const ITEM_NOT_FOUND = 44;

export class HarnessImportError extends Schema.TaggedError<HarnessImportError>()(
  "HarnessImportError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class OldKeychainError extends Schema.TaggedError<OldKeychainError>()("OldKeychainError", {
  accountKey: Schema.String,
  code: Schema.NullOr(Schema.Number),
  // ProcessRunner errors name the command and argument count, never stdout.
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `The old Harness Keychain item ${this.accountKey} could not be read (exit ${this.code ?? "none"}).`;
  }
}

type Cell = string | number | bigint | null | Uint8Array;
type Row = Record<string, Cell>;

export interface OldHarness {
  readonly accounts: ReadonlyArray<Row>;
  readonly scheduledTasks: ReadonlyArray<Row>;
  readonly sessions: ReadonlyArray<Row>;
  readonly events: ReadonlyArray<Row>;
}

/** Reads a copy of old Harness's `app.sqlite`; the copy is opened read-only. */
export const readOldHarness = (path: string) =>
  Effect.try({
    try: (): OldHarness => {
      const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
      try {
        const all = (query: string) => db.prepare(query).all() as Array<Row>;
        return {
          accounts: all("SELECT * FROM accounts ORDER BY id"),
          scheduledTasks: all("SELECT * FROM scheduled_tasks ORDER BY id"),
          sessions: all("SELECT * FROM agent_sessions ORDER BY id"),
          events: all("SELECT * FROM session_events ORDER BY session_id, seq"),
        };
      } finally {
        db.close();
      }
    },
    catch: (cause) =>
      new HarnessImportError({
        detail: `The old Harness database copy at ${path} could not be read: ${String(cause)}`,
      }),
  });

/** The old app's Keychain item, read with `security`; the owner may be asked to allow it. */
const readOldKeychainItem = Effect.fn("HarnessImport.readOldKeychainItem")(function* (
  accountKey: string,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const result = yield* runner
    .run({
      command: "/usr/bin/security",
      args: ["find-generic-password", "-s", OLD_KEYCHAIN_SERVICE, "-a", accountKey, "-w"],
      // The owner answers the Keychain prompt.
      timeout: "2 minutes",
    })
    .pipe(Effect.mapError((cause) => new OldKeychainError({ accountKey, code: null, cause })));
  if (result.code === ITEM_NOT_FOUND) return null;
  if (result.code !== 0) return yield* new OldKeychainError({ accountKey, code: result.code });
  const token = result.stdout.replace(/\r?\n$/, "");
  return token.trim() === "" ? null : token;
});

const text = (value: Cell | undefined) =>
  value === null || value === undefined ? null : String(value);
const int = (value: Cell | undefined) =>
  value === null || value === undefined ? null : Number(value);
const isDeleted = (row: Row) => row.deleted_at !== null && row.deleted_at !== undefined;

const WEEKDAY = /^[0-7](-[0-7])?$/u;

/** Five-field cron to a T3 schedule, only where the meaning is kept exactly. */
export function scheduleFromCron(cron: string): ScheduledTaskUpsertSchedule | null {
  const fields = cron.trim().split(/\s+/u);
  if (fields.length !== 5) return null;
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string];
  const everyMinutes = /^\*\/(\d+)$/u.exec(minute);
  if (everyMinutes && hour === "*" && day === "*" && month === "*" && weekday === "*") {
    const minutes = Number(everyMinutes[1]);
    // Only steps that divide the hour repeat on the same minutes every hour.
    return minutes >= 1 && 60 % minutes === 0
      ? { type: "interval", everyMs: minutes * 60_000 }
      : null;
  }
  if (!/^\d{1,2}$/u.test(minute) || !/^\d{1,2}$/u.test(hour) || day !== "*" || month !== "*") {
    return null;
  }
  if (Number(minute) > 59 || Number(hour) > 23) return null;
  const timeOfDay = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (weekday === "*") return { type: "fixed_time", timeOfDay };
  const days = new Set<number>();
  for (const part of weekday.split(",")) {
    if (!WEEKDAY.test(part)) return null;
    const [from, to = from] = part.split("-").map(Number) as [number, number?];
    if (from > to) return null;
    for (let value = from; value <= to; value++) days.add(value % 7);
  }
  return { type: "fixed_time", timeOfDay, weekdays: [...days].toSorted((a, b) => a - b) };
}

export interface ImportCounts {
  readonly mode: "dry-run" | "applied";
  readonly accounts: {
    readonly tokenAccounts: number;
    readonly imported: number;
    readonly alreadyPresent: number;
    readonly missingToken: number;
    readonly skippedSignedIn: number;
    readonly skippedDeleted: number;
  };
  readonly scheduledTasks: {
    readonly total: number;
    readonly imported: number;
    readonly alreadyPresent: number;
    readonly skippedDeleted: number;
    /** Name and reason for each task that needs the owner to recreate it by hand. */
    readonly unmapped: ReadonlyArray<string>;
  };
  readonly sessions: {
    readonly total: number;
    readonly imported: number;
    readonly alreadyPresent: number;
  };
  readonly events: { readonly total: number; readonly imported: number };
}

const decodeModel = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));
const encodeUnknownJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJson = (value: unknown) =>
  encodeUnknownJson(value).pipe(
    Effect.mapError(
      (cause) => new HarnessImportError({ detail: `Could not encode: ${cause.message}` }),
    ),
  );

const importTaskId = (oldId: number) => `scheduled-task:harness-import-${oldId}`;

export const importHarness = Effect.fn("HarnessImport.run")(function* (input: {
  readonly source: OldHarness;
  readonly apply: boolean;
  readonly backupPath: string | null;
  /** The server's default model, used where neither the project nor the old task names one. */
  readonly fallbackModel: ModelSelectionType | null;
}) {
  if (input.apply && (input.backupPath === null || !BACKUP_DIR.test(input.backupPath))) {
    return yield* new HarnessImportError({
      detail:
        "A real import needs --backup naming the backup folder, ~/Backups/<project>/INVR-595-<date>/.",
    });
  }
  const sql = yield* SqlClient.SqlClient;
  const router = yield* AccountRouter;
  const now = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));

  // Accounts: only token accounts carry anything to move; the signed-in one is `main` here too.
  const labels = new Set((yield* router.list()).map((account) => account.label));
  const live = input.source.accounts.filter((row) => !isDeleted(row));
  const tokenRows = live.filter((row) => int(row.kind) === TOKEN_KIND);
  const newAccounts = tokenRows.filter((row) => !labels.has(String(row.label)));

  // Scheduled tasks: mapped onto T3's scheduled_tasks, always switched off.
  const liveTasks = input.source.scheduledTasks.filter((row) => !isDeleted(row));
  const existingTasks = new Set(
    (yield* sql<{ task_id: string }>`
      SELECT task_id FROM scheduled_tasks WHERE task_id LIKE 'scheduled-task:harness-import-%'
    `).map((row) => row.task_id),
  );
  const unmapped: Array<string> = [];
  const taskRows: Array<Record<string, string | number | null>> = [];
  let tasksPresent = 0;
  for (const row of liveTasks) {
    const name = String(row.name);
    const id = importTaskId(Number(row.id));
    if (existingTasks.has(id)) {
      tasksPresent++;
      continue;
    }
    const schedule = scheduleFromCron(String(row.cron));
    if (schedule === null) {
      unmapped.push(`${name}: cron "${String(row.cron)}" has no exact T3 schedule`);
      continue;
    }
    const [project] = yield* sql<{ project_id: string; model: string | null }>`
      SELECT project_id, default_model_selection_json AS model
      FROM projection_projects
      WHERE workspace_root = ${String(row.cwd)} AND deleted_at IS NULL
      ORDER BY created_at ASC
      LIMIT 1
    `;
    if (project === undefined) {
      unmapped.push(`${name}: no project for ${String(row.cwd)}`);
      continue;
    }
    const base = Option.getOrNull(decodeModel(project.model ?? "null")) ?? input.fallbackModel;
    if (base === null) {
      unmapped.push(`${name}: no default model is set`);
      continue;
    }
    const oldModel = text(row.model);
    const code = text(row.ticket_code);
    taskRows.push({
      task_id: id,
      // The owner's approve asks for the task code; the title keeps it in view.
      title: code !== null && !name.includes(code) ? `${code} ${name}` : name,
      prompt: String(row.prompt),
      enabled: 0,
      schedule_json: yield* encodeJson(schedule),
      project_id: project.project_id,
      thread_id: null,
      thread_mode: "new_thread",
      send_mode: "queue",
      workspace_strategy_json: yield* encodeJson({ type: "root" }),
      model_selection_json: yield* encodeJson(
        oldModel === null ? base : { ...base, model: oldModel },
      ),
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_by: "user",
      creation_source: "server",
      created_at: now,
      updated_at: now,
      next_run_at: null,
      last_run_at: null,
      last_run_status: "never",
      last_run_error: null,
      run_count: 0,
    });
  }

  // Sessions and their events go to the archive once; a rerun skips what is there.
  const archived = new Set(
    (yield* sql<{ old_id: number }>`SELECT old_id FROM harness_archived_sessions`).map((row) =>
      Number(row.old_id),
    ),
  );
  const newSessions = input.source.sessions.filter((row) => !archived.has(Number(row.id)));
  const newSessionIds = new Set(newSessions.map((row) => Number(row.id)));
  const newEvents = input.source.events.filter((row) => newSessionIds.has(Number(row.session_id)));

  const counts = (imported: number): ImportCounts => ({
    mode: input.apply ? "applied" : "dry-run",
    accounts: {
      tokenAccounts: tokenRows.length,
      imported,
      alreadyPresent: tokenRows.length - newAccounts.length,
      missingToken: input.apply ? newAccounts.length - imported : 0,
      skippedSignedIn: live.length - tokenRows.length,
      skippedDeleted: input.source.accounts.length - live.length,
    },
    scheduledTasks: {
      total: input.source.scheduledTasks.length,
      imported: taskRows.length,
      alreadyPresent: tasksPresent,
      skippedDeleted: input.source.scheduledTasks.length - liveTasks.length,
      unmapped,
    },
    sessions: {
      total: input.source.sessions.length,
      imported: newSessions.length,
      alreadyPresent: input.source.sessions.length - newSessions.length,
    },
    events: { total: input.source.events.length, imported: newEvents.length },
  });

  if (!input.apply) return counts(newAccounts.length);

  const added: Array<string> = [];
  const write = Effect.gen(function* () {
    for (const row of taskRows) yield* sql`INSERT INTO scheduled_tasks ${sql.insert(row)}`;
    for (const row of newSessions) {
      yield* sql`INSERT INTO harness_archived_sessions ${sql.insert({
        old_id: Number(row.id),
        claude_session_id: String(row.claude_session_id),
        ticket_code: text(row.ticket_code),
        title: String(row.title),
        cwd: String(row.cwd),
        model: text(row.model),
        state: Number(row.state),
        parent_old_id: int(row.parent_session_id),
        rolled_into_old_id: int(row.rolled_into_id),
        branch: text(row.branch),
        worktree_path: text(row.worktree_path),
        last_report: text(row.last_report),
        created_at: text(row.created_at),
        updated_at: text(row.updated_at),
        deleted_at: text(row.deleted_at),
        imported_at: now,
      })}`;
    }
    for (const row of newEvents) {
      yield* sql`INSERT INTO harness_archived_session_events ${sql.insert({
        session_old_id: Number(row.session_id),
        seq: Number(row.seq),
        kind: String(row.kind),
        payload: String(row.payload),
        created_at: text(row.created_at),
      })}`;
    }
    // Last, so a failure here rolls the table writes back too.
    for (const row of newAccounts) {
      const key = text(row.keychain_key) ?? `account-${String(row.id)}`;
      const token = yield* readOldKeychainItem(key);
      if (token === null) continue;
      const account = yield* router.addTokenAccount({
        label: String(row.label),
        reservedFor: null,
        token,
      });
      added.push(account.id);
    }
    const result = counts(added.length);
    yield* sql`INSERT INTO harness_import_runs ${sql.insert({
      imported_at: now,
      backup_path: input.backupPath ?? "",
      counts_json: yield* encodeJson(result),
    })}`;
    return result;
  });

  return yield* sql.withTransaction(write).pipe(
    // Accounts live outside the database, so those this run added are taken back by hand.
    Effect.tapError(() =>
      Effect.forEach(added, (id) => router.removeAccount(id).pipe(Effect.ignore), {
        discard: true,
      }),
    ),
  );
});
