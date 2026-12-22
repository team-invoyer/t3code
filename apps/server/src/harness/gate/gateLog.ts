// The gate's log: one JSON line per decision, kept 30 days. A secret is masked before the line
// reaches the file or the memory, so nothing that reads the log can show one.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { maskSecrets } from "./maskSecrets.ts";
import { OWNER_SECRET } from "./ownerSecrets.ts";

export const KEEP_MS = 30 * 86_400_000;
const RECENT_ROWS = 200;

const CommandStatus = Schema.Literals([
  "allowed_once",
  "allowed_for_session",
  "denied",
  "closed",
  "auto_allowed",
  "refused",
]);
const Fields = {
  threadId: Schema.String,
  /** Empty or a tool's name where the command itself is not kept. */
  command: Schema.String,
  hosts: Schema.Array(Schema.String),
  reason: Schema.NullOr(Schema.String),
  /** Which rule of the Rules page decided; lines from before that page have none. */
  rule: Schema.optionalKey(Schema.String),
  /** The tool call a hook refused, so one that is read twice counts once. */
  call: Schema.optionalKey(Schema.String),
  at: Schema.Number,
};
const GateLogRow = Schema.Struct({ ...Fields, status: CommandStatus });
/** One command and how it was answered. */
export type GateLogRow = typeof GateLogRow.Type;

/** `hook_refused`: one of the owner's own hooks said no. `hooks_from`: since when those are kept. */
const StoredRow = Schema.Struct({
  ...Fields,
  status: Schema.Literals([...CommandStatus.literals, "hook_refused", "hooks_from"]),
});
type StoredRow = typeof StoredRow.Type;
export type GateLogEntry = Omit<StoredRow, "at">;
/** What the Rules page counts: no command. */
export type CountedRow = Omit<StoredRow, "command" | "threadId">;

const StoredLine = Schema.fromJsonString(StoredRow);
const decodeLine = Schema.decodeUnknownOption(StoredLine);
const encodeLine = Schema.encodeEffect(StoredLine);
const isCommandRow = Schema.is(GateLogRow);

const TOOL_NAME = /^(?:Read|Write|Edit|MultiEdit|NotebookEdit|Grep|Glob|Monitor|Bash)\b/u;

const masked = <T extends GateLogEntry>(entry: T): T => ({
  ...entry,
  command:
    entry.reason === OWNER_SECRET
      ? (TOOL_NAME.exec(entry.command)?.[0] ?? "Bash")
      : maskSecrets(entry.command, "command"),
  hosts: entry.hosts.map((host) => maskSecrets(host, "prose")),
  reason: entry.reason === null ? null : maskSecrets(entry.reason, "prose"),
});

/** Opens the log, trims it now and once a day. Without a file it lives in memory only. */
export const openGateLog = Effect.fn("GateLog.open")(function* (file: string | undefined) {
  const fileSystem = yield* FileSystem.FileSystem;
  // append and trim take turns: a trim replaces the file, and a line written meanwhile would be lost
  const lock = yield* Semaphore.make(1);
  let recent: Array<GateLogRow> = [];
  let counted: Array<CountedRow> = [];
  let hooksSince: number | undefined;

  const remember = (row: StoredRow) => {
    if (row.status === "hooks_from") {
      hooksSince ??= row.at;
      return;
    }
    if (isCommandRow(row)) {
      recent.push(row);
      if (recent.length > RECENT_ROWS) recent.shift();
    }
    if (row.status !== "auto_allowed") {
      const { command: _command, threadId: _threadId, ...rest } = row;
      counted.push(rest);
    }
  };

  /** The file's rows that stay, after writing them back when anything changed. */
  const trimFile = Effect.fn("GateLog.trimFile")(function* (logFile: string, oldest: number) {
    const text = yield* fileSystem.readFileString(logFile).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(""),
      ),
    );
    const rows = text.split("\n").flatMap((line) => {
      const row = Option.getOrUndefined(decodeLine(line));
      return row !== undefined && (row.at >= oldest || row.status === "hooks_from")
        ? [masked(row)]
        : [];
    });
    const lines = yield* Effect.forEach(rows, (row) => encodeLine(row));
    const next = lines.map((line) => `${line}\n`).join("");
    if (next !== text) {
      yield* fileSystem.writeFileString(`${logFile}.tmp`, next);
      yield* fileSystem.rename(`${logFile}.tmp`, logFile);
    }
    return rows;
  });

  const trimRows = lock.withPermits(1)(
    Effect.gen(function* () {
      const oldest = (yield* Clock.currentTimeMillis) - KEEP_MS;
      recent = recent.filter((row) => row.at >= oldest);
      counted = counted.filter((row) => row.at >= oldest);
      return file === undefined ? [] : yield* trimFile(file, oldest);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Gate log trim failed", { cause }).pipe(
          Effect.map((): Array<StoredRow> => []),
        ),
      ),
    ),
  );

  const write = Effect.fn("GateLog.append")(function* (entry: GateLogEntry) {
    if (entry.call !== undefined && counted.some(({ call }) => call === entry.call)) return;
    const row = { ...masked(entry), at: yield* Clock.currentTimeMillis };
    remember(row);
    if (file === undefined) return;
    yield* encodeLine(row).pipe(
      Effect.flatMap((line) => fileSystem.writeFileString(file, `${line}\n`, { flag: "a" })),
    );
  });
  /** Never fails: the gate appends before it answers, and a fault here must not become its answer. */
  const append = (entry: GateLogEntry) =>
    lock
      .withPermits(1)(write(entry))
      .pipe(Effect.catchCause((cause) => Effect.logWarning("Gate log write failed", { cause })));

  for (const row of yield* trimRows) remember(row);
  if (hooksSince === undefined)
    yield* append({ threadId: "", command: "", hosts: [], reason: null, status: "hooks_from" });
  yield* Effect.sleep("1 day").pipe(Effect.andThen(trimRows), Effect.forever, Effect.forkScoped);

  return {
    append,
    trim: Effect.asVoid(trimRows),
    /** The last commands, oldest first. */
    recent: (): ReadonlyArray<GateLogRow> => recent,
    counted: (): ReadonlyArray<CountedRow> => counted,
    hooksSince: hooksSince ?? (yield* Clock.currentTimeMillis),
  };
});
