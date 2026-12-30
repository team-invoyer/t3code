// oxlint-disable effecttsgo/node-builtin-import -- a long-lived child needs its pid and process group, which Effect's spawner does not expose.
import * as NodeChildProcess from "node:child_process";

import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  HarnessToolsError,
  type HarnessRunCommand,
  type HarnessRunList,
} from "@t3tools/contracts/harnessTools";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ProcessRunner from "../../processRunner.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { SERVER_ONLY_ENV } from "../accounts/sharedHome.ts";
import { RunLog } from "./runLog.ts";

// Ported from Harness `runs.rs`: dev servers and test runs the owner starts from Run & preview.
// Each is a child of this server in its own process group; Stop signals only a group this
// server created, and the server stops them all when it quits. Nothing is found or killed by name.

const LOCK_WAIT_SECONDS = "3600";
/** `lockf` exits with this when the lock is taken and it was told not to wait. */
const LOCK_TAKEN = 75;
const STOP_GRACE_MS = 5_000;
const STOP_WAIT_MS = 10_000;
const MAIL_URL = "http://127.0.0.1:8026";
const PACKAGE_SCRIPTS = ["dev", "start", "serve", "preview", "watch", "test"];
const HEAVY = /--parallel\b/u;
const decodePackageJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ scripts: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
  ),
);

const testLockFile = () =>
  `/tmp/claude-${typeof process.getuid === "function" ? process.getuid() : 501}/pest-full-suite.lock`;

export interface RunDefinition {
  readonly id: string;
  readonly project: string;
  readonly folder: string;
  readonly name: string;
  readonly command: string;
  readonly address: string | null;
  readonly heavy: boolean;
}

interface Entry {
  readonly child: NodeChildProcess.ChildProcess;
  readonly log: RunLog;
  readonly startedAt: string;
  status: "running" | "stopped" | "exited" | "failed";
  stopAsked: boolean;
  exitCode: number | null;
  error: string | null;
}

/** The command line a run spawns: heavy runs wait for the shared test lock first. */
export function runArgv(definition: Pick<RunDefinition, "command" | "heavy">, lockFile: string) {
  return definition.heavy
    ? ["lockf", "-k", "-t", LOCK_WAIT_SECONDS, lockFile, "/bin/sh", "-c", definition.command]
    : ["/bin/sh", "-c", definition.command];
}

/** A project's `t3.json` scripts, then its package.json scripts the Run screen offers. */
export function projectRuns(
  project: Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot" | "scripts">,
  packageScripts: ReadonlyArray<string>,
  runner: string,
): Array<RunDefinition> {
  const base = { project: project.title, folder: project.workspaceRoot };
  return [
    ...project.scripts.map((script) => ({
      ...base,
      id: `${project.id}:t3:${script.id}`,
      name: script.name,
      command: script.command,
      address: script.previewUrl ?? null,
      heavy: HEAVY.test(script.command),
    })),
    ...PACKAGE_SCRIPTS.filter((name) => packageScripts.includes(name)).map((name) => ({
      ...base,
      id: `${project.id}:package:${name}`,
      name,
      command: `${runner} run ${name}`,
      address: null,
      heavy: false,
    })),
  ];
}

function statusOf(definition: RunDefinition, entry: Entry | undefined): HarnessRunCommand {
  const { folder: _folder, ...shown } = definition;
  if (entry === undefined) {
    return { ...shown, status: "stopped", startedAt: null, exitCode: null, error: null };
  }
  return {
    ...shown,
    status:
      entry.status === "running"
        ? "running"
        : entry.status === "failed" || (entry.status === "exited" && entry.exitCode !== 0)
          ? "failed"
          : "stopped",
    startedAt: entry.startedAt,
    exitCode: entry.exitCode,
    error: entry.error,
  };
}

const runsError = (operation: string, reason: HarnessToolsError["reason"], detail: string) =>
  new HarnessToolsError({ operation, reason, detail });

export class HarnessRuns extends Context.Service<
  HarnessRuns,
  {
    readonly list: () => Effect.Effect<HarnessRunList, HarnessToolsError>;
    readonly start: (id: string) => Effect.Effect<void, HarnessToolsError>;
    /** Stops a run this server started; any other id is left alone. */
    readonly stop: (id: string) => Effect.Effect<void, HarnessToolsError>;
    readonly log: (id: string) => Effect.Effect<ReadonlyArray<string>>;
  }
>()("t3/harness/runs/HarnessRuns") {}

/** True once the run has ended, polling up to `ms`. */
const gone = Effect.fn("HarnessRuns.gone")(function* (entry: Entry, ms: number) {
  for (let waited = 0; entry.status === "running" && waited < ms; waited += 25) {
    yield* Effect.sleep("25 millis");
  }
  return entry.status !== "running";
});

const signalGroup = (entry: Entry, signal: NodeJS.Signals) => {
  const pid = entry.child.pid;
  if (pid === undefined || entry.status !== "running") return;
  try {
    // The negative pid is the group this server created at spawn, never anyone else's.
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
};

/** The runs over a command list; `definitions` is re-read on every list and start. */
export const makeRuns = Effect.fn("HarnessRuns.make")(function* (
  definitions: () => Effect.Effect<ReadonlyArray<RunDefinition>, HarnessToolsError>,
) {
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const http = yield* HttpClient.HttpClient;
  const entries = new Map<string, Entry>();
  const lockFile = testLockFile();

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const entry of entries.values()) {
        entry.stopAsked = true;
        signalGroup(entry, "SIGTERM");
      }
    }),
  );

  const lockHeld = Effect.fn("HarnessRuns.lockHeld")(function* () {
    if (!(yield* fs.exists(lockFile).pipe(Effect.orElseSucceed(() => false)))) return false;
    const probe = yield* runner
      .run({
        command: "lockf",
        args: ["-k", "-s", "-t", "0", lockFile, "true"],
        timeout: "3 seconds",
      })
      .pipe(Effect.option);
    return probe._tag === "Some" && probe.value.code === LOCK_TAKEN;
  });

  /** Caught messages, or null when Mailpit does not answer within 2 seconds. */
  const mailCount = Effect.fn("HarnessRuns.mailCount")(function* () {
    const reply = yield* Effect.gen(function* () {
      const response = yield* http.execute(
        HttpClientRequest.get(`${MAIL_URL}/api/v1/messages?limit=1`).pipe(
          HttpClientRequest.acceptJson,
        ),
      );
      if (response.status < 200 || response.status >= 300) return null;
      return yield* response.json;
    }).pipe(
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => null),
    );
    return mailTotal(reply);
  });

  const spawn = (definition: RunDefinition, startedAt: string) =>
    Effect.sync(() => {
      const known = entries.get(definition.id);
      if (known?.status === "running") return "already-running" as const;
      const env = { ...process.env };
      for (const key of SERVER_ONLY_ENV) delete env[key];
      const [command, ...args] = runArgv(definition, lockFile);
      const child = NodeChildProcess.spawn(command!, args, {
        cwd: definition.folder,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const entry: Entry = {
        child,
        log: new RunLog(),
        startedAt,
        status: "running",
        stopAsked: false,
        exitCode: null,
        error: null,
      };
      entries.set(definition.id, entry);
      const write = (chunk: Buffer) => entry.log.push(chunk.toString("utf8"));
      child.stdout?.on("data", write);
      child.stderr?.on("data", write);
      child.on("error", (error) => {
        entry.status = "failed";
        entry.error = error.message;
      });
      child.on("exit", (code) => {
        entry.exitCode = code;
        if (entry.status === "running") entry.status = entry.stopAsked ? "stopped" : "exited";
      });
      return "started" as const;
    });

  return HarnessRuns.of({
    list: Effect.fn("HarnessRuns.list")(function* () {
      const [found, held, mail] = yield* Effect.all([definitions(), lockHeld(), mailCount()], {
        concurrency: 3,
      });
      return {
        commands: found.map((definition) => statusOf(definition, entries.get(definition.id))),
        environment: { lockFile, lockHeld: held, mailCount: mail, mailUrl: MAIL_URL },
      };
    }),

    start: Effect.fn("HarnessRuns.start")(function* (id) {
      const definition = (yield* definitions()).find((entry) => entry.id === id);
      if (definition === undefined) {
        return yield* runsError("start", "not-found", "That command is no longer listed.");
      }
      const isFolder = yield* fs.stat(definition.folder).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
      if (!isFolder) {
        return yield* runsError(
          "start",
          "not-found",
          `The folder ${definition.folder} does not exist.`,
        );
      }
      const startedAt = DateTime.formatIso(yield* DateTime.now);
      if ((yield* spawn(definition, startedAt)) === "already-running") {
        return yield* runsError("start", "stale", "This command is already running.");
      }
    }),

    stop: Effect.fn("HarnessRuns.stop")(function* (id) {
      const entry = entries.get(id);
      if (entry === undefined || entry.status !== "running") return;
      entry.stopAsked = true;
      signalGroup(entry, "SIGTERM");
      if (!(yield* gone(entry, STOP_GRACE_MS))) {
        signalGroup(entry, "SIGKILL");
        yield* gone(entry, STOP_WAIT_MS - STOP_GRACE_MS);
      }
    }),

    log: Effect.fn("HarnessRuns.log")(function* (id) {
      return yield* Effect.sync(() => entries.get(id)?.log.tail() ?? []);
    }),
  });
});

/** Commands of every T3 project under the Harness projects root that is not archived. */
const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService;
  const folders = yield* ProjectFolders;

  const packageRunner = Effect.fn("HarnessRuns.packageRunner")(function* (folder: string) {
    const has = (file: string) =>
      fs.exists(path.join(folder, file)).pipe(Effect.orElseSucceed(() => false));
    if (yield* has("pnpm-lock.yaml")) return "pnpm";
    if (yield* has("yarn.lock")) return "yarn";
    if ((yield* has("bun.lock")) || (yield* has("bun.lockb"))) return "bun";
    return "npm";
  });

  const packageScripts = Effect.fn("HarnessRuns.packageScripts")(function* (folder: string) {
    const text = yield* fs
      .readFileString(path.join(folder, "package.json"))
      .pipe(Effect.orElseSucceed(() => null));
    if (text === null) return [];
    const json = yield* decodePackageJson(text).pipe(Effect.orElseSucceed(() => null));
    return json?.scripts === undefined ? [] : Object.keys(json.scripts);
  });

  const definitions = Effect.fn("HarnessRuns.definitions")(function* () {
    const shells = yield* projects
      .listShells()
      .pipe(Effect.mapError((error) => runsError("list", "unexpected", error.message)));
    const root = yield* folders
      .root()
      .pipe(Effect.mapError((error) => runsError("list", "unexpected", error.message)));
    const live = shells.filter(
      (project) =>
        (project.archivedAt ?? null) === null && underRoot(path, root, project.workspaceRoot),
    );
    const perProject = yield* Effect.forEach(
      live,
      (project) =>
        Effect.all([
          packageScripts(project.workspaceRoot),
          packageRunner(project.workspaceRoot),
        ]).pipe(Effect.map(([scripts, run]) => projectRuns(project, scripts, run))),
      { concurrency: 4 },
    );
    return perProject.flat();
  });

  return yield* makeRuns(definitions);
});

/** A folder inside `root`, not the root itself. */
export function underRoot(
  path: Pick<Path.Path, "relative" | "isAbsolute">,
  root: string,
  folder: string,
) {
  const relative = path.relative(root, folder);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function mailTotal(json: unknown): number | null {
  if (json === null || typeof json !== "object") return null;
  const record = json as { total?: unknown; messages_count?: unknown };
  const total = typeof record.total === "number" ? record.total : record.messages_count;
  return typeof total === "number" && Number.isFinite(total) ? total : null;
}

export const layer = Layer.effect(HarnessRuns, make).pipe(Layer.provide(ProcessRunner.layer));
