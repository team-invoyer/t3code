// oxlint-disable effecttsgo/node-builtin-import -- a process this server did not start, to prove Stop never reaches it.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ProcessRunner from "../../processRunner.ts";
import {
  HarnessRuns,
  mailTotal,
  makeRuns,
  projectRuns,
  runArgv,
  underRoot,
  type RunDefinition,
} from "./HarnessRuns.ts";
import { LOG_LINES, RunLog, stripAnsi } from "./runLog.ts";

const definition = (id: string, command: string): RunDefinition => ({
  id,
  project: "demo",
  folder: process.cwd(),
  name: id,
  command,
  address: null,
  heavy: false,
});

const httpLayer = (answer: "down" | number) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      answer === "down"
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error("connect ECONNREFUSED 127.0.0.1:8026"),
              }),
            }),
          )
        : Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json({ total: answer, messages: [] })),
          ),
    ),
  );

const runsLayer = (definitions: ReadonlyArray<RunDefinition>, mail: "down" | number) =>
  Layer.effect(
    HarnessRuns,
    makeRuns(() => Effect.succeed(definitions)),
  ).pipe(
    Layer.provide(ProcessRunner.layer),
    Layer.provide(Layer.merge(NodeServices.layer, httpLayer(mail))),
  );

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("Run & preview", () => {
  it.live("stops only what it started; another process and unknown ids are left alone", () =>
    Effect.gen(function* () {
      const stranger = NodeChildProcess.spawn("/bin/sleep", ["30"], { stdio: "ignore" });
      yield* Effect.addFinalizer(() => Effect.sync(() => stranger.kill("SIGKILL")));
      const runs = yield* HarnessRuns;

      yield* runs.start("server");
      yield* runs.stop("not-started");
      yield* runs.stop(`${stranger.pid}`);
      const running = (yield* runs.list()).commands.find((command) => command.id === "server");
      assert.strictEqual(running?.status, "running");

      yield* runs.stop("server");
      const stopped = (yield* runs.list()).commands.find((command) => command.id === "server");
      assert.strictEqual(stopped?.status, "stopped");
      assert.isTrue(alive(stranger.pid!));
      assert.include((yield* runs.log("server")).join("\n"), "ready");
    }).pipe(
      Effect.scoped,
      Effect.provide(runsLayer([definition("server", "echo ready; exec /bin/sleep 30")], 4)),
    ),
  );

  it.live("a second start of a running command is refused, an unlisted one is not found", () =>
    Effect.gen(function* () {
      const runs = yield* HarnessRuns;
      yield* runs.start("server");
      const again = yield* runs.start("server").pipe(Effect.flip);
      assert.strictEqual(again.reason, "stale");
      const unknown = yield* runs.start("nope").pipe(Effect.flip);
      assert.strictEqual(unknown.reason, "not-found");
      yield* runs.stop("server");
    }).pipe(Effect.provide(runsLayer([definition("server", "exec /bin/sleep 30")], 0))),
  );

  it.live("Mailpit down reads as unavailable, not as an error", () =>
    Effect.gen(function* () {
      const list = yield* (yield* HarnessRuns).list();
      assert.isNull(list.environment.mailCount);
      assert.strictEqual(list.environment.mailUrl, "http://127.0.0.1:8026");
    }).pipe(Effect.provide(runsLayer([], "down"))),
  );

  it.effect("Mailpit's count is read", () =>
    Effect.gen(function* () {
      const list = yield* (yield* HarnessRuns).list();
      assert.strictEqual(list.environment.mailCount, 4);
    }).pipe(Effect.provide(runsLayer([], 4))),
  );
});

describe("run commands", () => {
  it("lists t3.json scripts, then the package scripts the screen offers", () => {
    const runs = projectRuns(
      {
        id: "p1" as never,
        title: "Shop",
        workspaceRoot: "/work/shop",
        scripts: [
          {
            id: "dev",
            name: "Dev",
            command: "vp run dev",
            icon: "play",
            runOnWorktreeCreate: false,
            previewUrl: "http://shop.test:5173",
          },
          {
            id: "suite",
            name: "Suite",
            command: "php artisan test --parallel --processes=4",
            icon: "test",
            runOnWorktreeCreate: false,
          },
        ],
      },
      ["build", "dev", "lint", "test"],
      "pnpm",
    );
    assert.deepStrictEqual(
      runs.map(({ id, command, address, heavy }) => ({ id, command, address, heavy })),
      [
        { id: "p1:t3:dev", command: "vp run dev", address: "http://shop.test:5173", heavy: false },
        {
          id: "p1:t3:suite",
          command: "php artisan test --parallel --processes=4",
          address: null,
          heavy: true,
        },
        { id: "p1:package:dev", command: "pnpm run dev", address: null, heavy: false },
        { id: "p1:package:test", command: "pnpm run test", address: null, heavy: false },
      ],
    );
  });

  it("heavy runs wait for the shared test lock", () => {
    assert.deepStrictEqual(runArgv({ command: "pest --parallel", heavy: true }, "/tmp/x.lock"), [
      "lockf",
      "-k",
      "-t",
      "3600",
      "/tmp/x.lock",
      "/bin/sh",
      "-c",
      "pest --parallel",
    ]);
    assert.deepStrictEqual(runArgv({ command: "npm run dev", heavy: false }, "/tmp/x.lock"), [
      "/bin/sh",
      "-c",
      "npm run dev",
    ]);
  });

  it("reads Mailpit's total from either field", () => {
    assert.strictEqual(mailTotal({ total: 7 }), 7);
    assert.strictEqual(mailTotal({ messages_count: 2 }), 2);
    assert.isNull(mailTotal({ unexpected: true }));
    assert.isNull(mailTotal(null));
  });

  it("lists only projects inside the projects root", () => {
    const root = "/Users/me/Code";
    assert.isTrue(underRoot(NodePath.posix, root, "/Users/me/Code/abc"));
    assert.isFalse(underRoot(NodePath.posix, root, root));
    assert.isFalse(underRoot(NodePath.posix, root, "/Users/me/Code-old/abc"));
    assert.isFalse(underRoot(NodePath.posix, root, "/Users/me/work/t3code"));
  });
});

describe("RunLog", () => {
  it("drops colour and link codes", () => {
    assert.strictEqual(
      stripAnsi("\u001B[32mready\u001B[0m in 3 ms \u001B]8;;http://x\u0007link\u001B]8;;\u0007"),
      "ready in 3 ms link",
    );
  });

  it("keeps the last 200 lines and an unfinished one", () => {
    const log = new RunLog();
    for (let number = 0; number < 250; number += 1) log.push(`line ${number}\n`);
    log.push("half a li");
    const tail = log.tail();
    assert.strictEqual(tail.length, LOG_LINES + 1);
    assert.strictEqual(tail[0], "line 50");
    assert.strictEqual(tail.at(-1), "half a li");
    log.push("ne\r\nnext\rlast\n");
    assert.deepStrictEqual(log.tail().slice(-3), ["half a line", "next", "last"]);
  });
});
