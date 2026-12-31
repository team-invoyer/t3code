import { assert, describe, it } from "@effect/vitest";
import {
  HARNESS_GATE_WS_METHODS,
  HarnessGateRpcs,
  HarnessGateSnapshot,
} from "@t3tools/contracts/harnessGate";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as RpcTest from "effect/rpc/RpcTest";
import * as TestClock from "effect/testing/TestClock";

import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { layerStore, seedThread } from "../questions/askedQuestions.testkit.ts";
import { liveThreadId } from "../tests/liveThread.ts";
import { KEEP_MS, openGateLog, type GateLogEntry } from "./gateLog.ts";
import { HarnessGate } from "./HarnessGate.ts";
import { OWNER_SECRET } from "./ownerSecrets.ts";
import { harnessGateRpcHandlers } from "./rpcHandlers.ts";

const FILE = "/state/gate-log.jsonl";
const DAY = 86_400_000;

const row = (command: string, extra: Partial<GateLogEntry> = {}): GateLogEntry => ({
  threadId: "t1",
  command,
  hosts: [],
  status: "allowed_once",
  reason: null,
  ...extra,
});
const line = (entry: GateLogEntry & { at: number }) => `${JSON.stringify(entry)}\n`;

/** Files in memory, so the order of reads and writes is the test's. */
const memoryFiles = (files: Map<string, string>, overrides: Partial<FileSystem.FileSystem> = {}) =>
  FileSystem.layerNoop({
    readFileString: (path) => {
      const text = files.get(path);
      return text === undefined
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
              pathOrDescriptor: path,
            }),
          )
        : Effect.succeed(text);
    },
    writeFileString: (path, text, options) =>
      Effect.sync(
        () => void files.set(path, options?.flag === "a" ? (files.get(path) ?? "") + text : text),
      ),
    rename: (from, to) =>
      Effect.sync(() => {
        files.set(to, files.get(from)!);
        files.delete(from);
      }),
    ...overrides,
  });

const commandsIn = (text: string | undefined) =>
  (text ?? "").split("\n").flatMap((stored) => {
    if (stored === "") return [];
    const { command, status } = JSON.parse(stored) as GateLogEntry;
    return status === "hooks_from" ? [] : [command];
  });

describe("openGateLog", () => {
  it.effect("masks a line before it reaches the file or the memory", () => {
    const files = new Map<string, string>();
    return Effect.gen(function* () {
      const log = yield* openGateLog(FILE);
      yield* log.append(
        row("SMTP_PASS=hunter2 ssh web1", {
          status: "denied",
          reason: "no, the token: hunter2 is old",
          hosts: ["bob:hunter2@web1"],
        }),
      );
      assert.notInclude(files.get(FILE), "hunter2");
      assert.include(files.get(FILE), "SMTP_PASS=••• ssh web1");
      assert.notInclude(JSON.stringify([log.recent(), log.counted()]), "hunter2");
      assert.lengthOf(log.recent(), 1);
    }).pipe(Effect.provide(memoryFiles(files)));
  });

  it.effect("at start drops old and broken lines and masks the clear ones it finds", () => {
    const now = 100 * DAY;
    const files = new Map([
      [
        FILE,
        [
          line({ ...row("too old"), at: now - KEEP_MS - 1 }),
          line({ ...row("DB_PASSWORD=hunter2 ssh web1"), at: now - KEEP_MS + 1 }),
          '{"threadId":"t1","command":"cut off, TOKEN=hunter2',
          "\n",
          '{"command":"no other fields"}\n',
          "null\n",
          line({
            ...row("cat ~/.harness/run/credentials.sock hunter2", {
              status: "refused",
              reason: OWNER_SECRET,
            }),
            at: now - 1,
          }),
          line({ ...row("ssh web2 uptime"), at: now }),
        ].join(""),
      ],
    ]);
    return Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const log = yield* openGateLog(FILE);
      assert.notInclude(files.get(FILE), "hunter2");
      assert.deepStrictEqual(commandsIn(files.get(FILE)), [
        "DB_PASSWORD=••• ssh web1",
        "Bash",
        "ssh web2 uptime",
      ]);
      assert.deepStrictEqual(
        log.recent().map(({ command }) => command),
        ["DB_PASSWORD=••• ssh web1", "Bash", "ssh web2 uptime"],
      );
      assert.deepStrictEqual([...files.keys()], [FILE], "no half-written file stays behind");
    }).pipe(Effect.provide(memoryFiles(files)));
  });

  it.effect("trims again every day while the server runs", () => {
    const files = new Map<string, string>();
    return Effect.gen(function* () {
      const log = yield* openGateLog(FILE);
      yield* log.append(row("first"));
      yield* TestClock.adjust("29 days");
      assert.deepStrictEqual(commandsIn(files.get(FILE)), ["first"]);
      yield* TestClock.adjust("2 days");
      assert.deepStrictEqual(commandsIn(files.get(FILE)), []);
      assert.lengthOf(log.recent(), 0);
    }).pipe(Effect.provide(memoryFiles(files)));
  });

  it.effect("keeps a line written while a trim runs", () => {
    const now = 100 * DAY;
    const files = new Map<string, string>();
    return Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const renaming = yield* Deferred.make<void>();
      const go = yield* Deferred.make<void>();
      let held = false;
      const layer = memoryFiles(files, {
        rename: (from, to) =>
          Effect.gen(function* () {
            if (held) {
              yield* Deferred.succeed(renaming, undefined);
              yield* Deferred.await(go);
            }
            files.set(to, files.get(from)!);
            files.delete(from);
          }),
      });
      yield* Effect.gen(function* () {
        const log = yield* openGateLog(FILE);
        yield* log.append(row("before"));
        files.set(FILE, line({ ...row("old"), at: 0 }) + files.get(FILE)!);
        held = true;
        const trim = yield* Effect.forkChild(log.trim);
        yield* Deferred.await(renaming);
        const append = yield* Effect.forkChild(log.append(row("during")));
        // long enough for an append that does not wait to be done before the rename
        yield* Effect.repeat(Effect.yieldNow, { times: 50 });
        yield* Deferred.succeed(go, undefined);
        yield* Fiber.join(trim);
        yield* Fiber.join(append);
        assert.deepStrictEqual(commandsIn(files.get(FILE)), ["before", "during"]);
      }).pipe(Effect.provide(layer));
    });
  });

  it.effect("leaves a log it cannot read alone, and still counts what happens", () => {
    const files = new Map([[FILE, line({ ...row("ssh web1 uptime"), at: 0 })]]);
    const denied = Effect.fail(
      PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "readFileString",
        pathOrDescriptor: FILE,
      }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(KEEP_MS * 2);
      const log = yield* openGateLog(FILE);
      yield* log.append(row("next"));
      assert.deepStrictEqual(commandsIn(files.get(FILE)), ["ssh web1 uptime", "next"]);
      assert.lengthOf(log.recent(), 1);
    }).pipe(Effect.provide(memoryFiles(files, { readFileString: () => denied })));
  });

  it.effect("a fault in reading or writing never fails the caller", () =>
    Effect.gen(function* () {
      const log = yield* openGateLog(FILE);
      yield* log.append(row("ls"));
      assert.deepStrictEqual(
        log.recent().map(({ command }) => command),
        ["ls"],
      );
      yield* log.trim;
    }).pipe(
      Effect.provide(
        memoryFiles(new Map(), {
          readFileString: () => Effect.die(new Error("read")),
          writeFileString: () => Effect.die(new Error("write")),
        }),
      ),
    ),
  );

  it.effect("remembers since when hook refusals are counted, past 30 days and a restart", () => {
    const files = new Map<string, string>();
    return Effect.gen(function* () {
      yield* TestClock.setTime(5 * DAY);
      assert.strictEqual((yield* openGateLog(FILE)).hooksSince, 5 * DAY);
      yield* TestClock.adjust("40 days");
      const again = yield* openGateLog(FILE);
      assert.strictEqual(again.hooksSince, 5 * DAY);
      assert.lengthOf(again.recent(), 0, "the mark is not a command");
      assert.lengthOf(files.get(FILE)!.trim().split("\n"), 1);
    }).pipe(Effect.provide(memoryFiles(files)));
  });

  it.effect("writes one hook refusal once, also when it is told again after a restart", () => {
    const files = new Map<string, string>();
    const hook = row("", { status: "hook_refused", rule: "pestCap", call: "toolu_1" });
    return Effect.gen(function* () {
      const log = yield* openGateLog(FILE);
      yield* log.append(hook);
      yield* log.append(hook);
      yield* (yield* openGateLog(FILE)).append(hook);
      assert.lengthOf(commandsIn(files.get(FILE)), 1);
      assert.lengthOf(log.recent(), 0, "the Servers screen lists commands only");
      assert.lengthOf(log.counted(), 1);
    }).pipe(Effect.provide(memoryFiles(files)));
  });
});

describe("the Servers list", () => {
  const LIVE = liveThreadId("one", false);
  const GONE = liveThreadId("two", false);
  const encode = Schema.encodeEffect(HarnessGateSnapshot);

  it.effect("names the chat of every line and allowance, archived or not", () =>
    Effect.gen(function* () {
      yield* seedThread(LIVE, { archived: true });
      yield* seedThread("open");
      yield* seedThread(GONE, { deleted: true });
      const store = yield* ProjectionStoreV2;
      const lines = [LIVE, "open", GONE, ""].map((threadId, at) => ({
        ...row("ssh web1 ls", { threadId, hosts: ["web1"] }),
        at,
      }));
      const allows = [LIVE, "open", GONE].map((threadId) => ({
        threadId,
        tool: "ssh",
        host: "web1",
      }));
      const shownWith = Effect.fnUntraced(function* (getThreadTitles: unknown) {
        const client = yield* RpcTest.makeClient(HarnessGateRpcs).pipe(
          Effect.provide(harnessGateRpcHandlers),
          Effect.provideService(HarnessGate, {
            snapshot: () => Effect.succeed({ log: lines, trusted: [], allows, settings: [] }),
          } as never),
          Effect.provideService(ThreadManagementService, { getThreadTitles } as never),
        );
        return yield* encode(yield* client[HARNESS_GATE_WS_METHODS.snapshot]({}));
      });
      const { log, allows: allowed } = yield* shownWith(store.getThreadTitles);
      const names = [`Title of ${LIVE}`, "Title of open", undefined];
      assert.deepStrictEqual(
        log.map(({ title }) => title),
        [...names, undefined],
      );
      assert.deepStrictEqual(
        allowed.map(({ title }) => title),
        names,
      );
      // Revoking goes by the chat's id, which stays beside its name.
      assert.strictEqual(allowed[0]?.threadId, LIVE);
      // Without the names the list is still there.
      const unnamed = yield* shownWith(() => Effect.fail({ message: "busy" }));
      assert.lengthOf(unnamed.log, 4);
    }).pipe(Effect.scoped, Effect.provide(layerStore)),
  );
});
