// oxlint-disable effecttsgo/node-builtin-import -- the fake native host is a plain Node socket client, as the real host is.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as ExtensionBridge from "./extensionBridge.ts";

const SENTINEL = "SENTINEL-pw-7f3a9c";
const SECRET = "SENTINEL-host-secret-0123456789abcdef0123456789";

interface FakeHost {
  readonly seen: Array<Record<string, unknown>>;
  readonly socket: NodeNet.Socket;
  /** Resolves when the host has received the next `fill` line. */
  readonly nextFill: () => Promise<void>;
  /** Everything the server wrote to this host, as it came over the socket. */
  readonly received: () => string;
  /** Waits until the host has received `count` lines after `ready`. */
  readonly seenReaches: (count: number) => Effect.Effect<void>;
}

/**
 * A fake native host: says hello, waits for the server's `ready`, then answers every `fill` with
 * `answer(message)` (null = never answer).
 */
const connectHost = (
  socketPath: string,
  answer: (message: Record<string, unknown>) => object | null,
  secret = SECRET,
) =>
  Effect.callback<FakeHost>((resume) => {
    const seen: Array<Record<string, unknown>> = [];
    let onFill: (() => void) | null = null;
    let onSeen = () => {};
    let received = "";
    const socket = NodeNet.createConnection(socketPath, () =>
      socket.write(`${JSON.stringify({ type: "hello", version: 1, secret })}\n`),
    );
    const host: FakeHost = {
      seen,
      socket,
      nextFill: () => new Promise((resolve) => (onFill = resolve)),
      received: () => received,
      seenReaches: (count) =>
        Effect.callback<void>((done) => {
          onSeen = () => {
            if (seen.length >= count) done(Effect.void);
          };
          onSeen();
        }),
    };
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      received += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const message = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>;
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (message.type === "ready") {
          resume(Effect.succeed(host));
          continue;
        }
        seen.push(message);
        onFill?.();
        onSeen();
        const reply = answer(message);
        if (reply !== null) socket.write(`${JSON.stringify({ id: message.id, ...reply })}\n`);
      }
    });
  });

const request: ExtensionBridge.FillRequest = {
  tabId: 7,
  expectedOrigin: "http://shop.test",
  fields: [{ kind: "password", value: Redacted.make(SENTINEL) }],
};

const picture = (tabId: number, title = "") =>
  ({ type: "mirror_frame", tabId, jpeg: "AA==", url: "https://shop.test/", title }) as const;
const tabState = (tabId: number, state: "paused" | "closed") =>
  ({ type: "mirror_state", tabId, state }) as const;

/** Answers as the extension does in a Chrome profile that has these tabs, each with a login form. */
const profileWith =
  (...tabs: ReadonlyArray<number>) =>
  (message: Record<string, unknown>) => {
    const tabId = message.tabId as number;
    const has = tabs.includes(tabId);
    if (message.type === "mirror_start") return has ? picture(tabId) : tabState(tabId, "closed");
    if (message.type !== "fill") return null;
    if (!has) return { type: "fill_result", status: "tab_not_found" };
    return (message.fields as ReadonlyArray<unknown>).length === 0
      ? { type: "fill_result", status: "field_not_found" }
      : { type: "fill_result", status: "filled", filled: ["password"] };
  };

const tell = (host: FakeHost, message: object) => host.socket.write(`${JSON.stringify(message)}\n`);

/** What the live view hears, in order. */
const mirrorEvents = (bridge: ExtensionBridge.ExtensionBridge["Service"]) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<ExtensionBridge.MirrorHostEvent>();
    yield* bridge.onMirror((event) => Queue.offerUnsafe(queue, event));
    return queue;
  });

const FILLED = { status: "filled", filled: ["password"] } as const;

/** A rejected host: the server closes it without a `ready`. Resolves `"closed"` or `"ready"`. */
const rejectedHello = (socketPath: string, secret: string) =>
  Effect.callback<"closed" | "ready">((resume) => {
    const socket = NodeNet.createConnection(socketPath, () =>
      socket.write(`${JSON.stringify({ type: "hello", version: 1, secret })}\n`),
    );
    socket.on("data", (chunk) => {
      if (chunk.toString("utf8").includes("ready")) resume(Effect.succeed("ready"));
    });
    socket.on("close", () => resume(Effect.succeed("closed")));
  });

// This test process is no child of Chrome; each test says what the peer check answers.
const chromeHost = () => Promise.resolve(true);

const withBridge = <A, E>(
  body: (
    socketPath: string,
    bridge: ExtensionBridge.ExtensionBridge["Service"],
    secretPath: string,
  ) => Effect.Effect<A, E>,
  peerIsHost: (socket: NodeNet.Socket) => Promise<boolean> = chromeHost,
) =>
  Effect.gen(function* () {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "u22-"));
    const socketPath = NodePath.join(dir, "run", "credentials.sock");
    const secretPath = NodePath.join(dir, "host.secret");
    NodeFS.writeFileSync(secretPath, `${SECRET}\n`, { mode: 0o600 });
    const result = yield* Effect.gen(function* () {
      const bridge = yield* ExtensionBridge.ExtensionBridge;
      assert.strictEqual(NodeFS.statSync(socketPath).mode & 0o777, 0o600);
      assert.strictEqual(NodeFS.statSync(NodePath.dirname(socketPath)).mode & 0o777, 0o700);
      return yield* body(socketPath, bridge, secretPath);
    }).pipe(
      Effect.provide(
        Layer.fresh(ExtensionBridge.layerUnixSocket(socketPath, secretPath, peerIsHost)),
      ),
    );
    assert.isFalse(NodeFS.existsSync(socketPath), "socket removed on stop");
    NodeFS.rmSync(dir, { recursive: true, force: true });
    return result;
  });

describe("ExtensionBridge (unix socket)", () => {
  it.live("round-trips a fill through the host and keeps the reply value-free", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* bridge.send(request), { status: "extension_unavailable" });

        const host = yield* connectHost(socketPath, () => ({
          type: "fill_result",
          status: "filled",
          filled: ["password"],
        }));
        const reply = yield* bridge.send(request);
        assert.deepStrictEqual(reply, { status: "filled", filled: ["password"] });
        const sent = host.seen[0]!;
        assert.strictEqual(sent.type, "fill");
        assert.deepStrictEqual(sent.fields, [{ kind: "password", value: SENTINEL }]);
        assert.strictEqual(sent.tabId, 7);
        assert.strictEqual(sent.expectedOrigin, "http://shop.test");
        assert.notInclude(JSON.stringify(reply), SENTINEL);
        host.socket.destroy();
      }),
    ),
  );

  it.live(
    "v3 mirror: start/stop go to the host; frames over 64 KiB and host changes come back",
    () =>
      withBridge((socketPath, bridge) =>
        Effect.scoped(
          Effect.gen(function* () {
            const events: ExtensionBridge.MirrorHostEvent[] = [];
            let waiter: { count: number; resolve: () => void } | null = null;
            yield* bridge.onMirror((event) => {
              events.push(event);
              if (waiter !== null && events.length >= waiter.count) waiter.resolve();
            });
            const eventsReach = (count: number) =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => {
                    if (events.length >= count) resolve();
                    else waiter = { count, resolve };
                  }),
              );
            assert.isFalse(yield* bridge.mirror({ type: "mirror_start", tabId: 7 }));

            const host = yield* connectHost(socketPath, () => null);
            assert.deepStrictEqual(events, [{ type: "host", connected: true }]);
            const started = host.nextFill();
            assert.isTrue(yield* bridge.mirror({ type: "mirror_start", tabId: 7 }));
            yield* Effect.promise(() => started);
            assert.deepStrictEqual(host.seen, [{ type: "mirror_start", tabId: 7 }]);

            const frame = {
              type: "mirror_frame",
              tabId: 7,
              jpeg: "A".repeat(300_000),
              url: "https://shop.test/a",
              title: "A",
            } as const;
            host.socket.write(`${JSON.stringify(frame)}\n`);
            host.socket.write(
              `${JSON.stringify({ type: "mirror_state", tabId: 7, state: "paused" })}\n`,
            );
            host.socket.write(
              `${JSON.stringify({ type: "mirror_state", tabId: 7, state: "evil" })}\n`,
            );
            // The bad state line is dropped, so the paused state is the third event.
            yield* eventsReach(3);
            assert.deepStrictEqual(events.slice(1), [
              frame,
              { type: "mirror_state", tabId: 7, state: "paused" },
            ]);

            host.socket.destroy();
            yield* eventsReach(4);
            assert.deepStrictEqual(events.at(-1), { type: "host", connected: false });
          }),
        ),
      ),
  );

  it.live("maps the extension's statuses and a vanished host", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const statuses = ["origin_mismatch", "tab_not_found", "field_not_found"];
        const host = yield* connectHost(socketPath, (message) =>
          message.tabId === 99 ? null : { type: "fill_result", status: statuses.shift() },
        );
        assert.deepStrictEqual(yield* bridge.send(request), { status: "origin_mismatch" });
        assert.deepStrictEqual(yield* bridge.send(request), { status: "origin_mismatch" });
        assert.deepStrictEqual(yield* bridge.send(request), { status: "field_not_found" });

        // A host that dies mid-fill answers extension_unavailable, not a hang.
        const received = host.nextFill();
        const pending = yield* Effect.forkChild(bridge.send({ ...request, tabId: 99 }));
        yield* Effect.promise(() => received);
        host.socket.destroy();
        assert.deepStrictEqual(yield* Fiber.join(pending), { status: "extension_unavailable" });
      }),
    ),
  );

  it.live("refuses a host with the wrong secret and keeps the good host", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        assert.strictEqual(yield* rejectedHello(socketPath, "x".repeat(43)), "closed");
        assert.deepStrictEqual(yield* bridge.send(request), { status: "extension_unavailable" });

        const good = yield* connectHost(socketPath, () => ({
          type: "fill_result",
          status: "filled",
          filled: ["password"],
        }));
        assert.strictEqual(yield* rejectedHello(socketPath, "wrong"), "closed");
        assert.deepStrictEqual(yield* bridge.send(request), {
          status: "filled",
          filled: ["password"],
        });
        good.socket.destroy();
      }),
    ),
  );

  it.live("refuses every host while the secret file is loose or missing", () =>
    withBridge((socketPath, bridge, secretPath) =>
      Effect.gen(function* () {
        NodeFS.chmodSync(secretPath, 0o644);
        assert.strictEqual(yield* rejectedHello(socketPath, SECRET), "closed");
        NodeFS.rmSync(secretPath);
        assert.strictEqual(yield* rejectedHello(socketPath, SECRET), "closed");
        assert.deepStrictEqual(yield* bridge.send(request), { status: "extension_unavailable" });
        // A restored file works again without a restart.
        NodeFS.writeFileSync(secretPath, SECRET, { mode: 0o600 });
        const host = yield* connectHost(socketPath, () => null);
        host.socket.destroy();
      }),
    ),
  );

  it.live("logs a rejection without the secret", () =>
    Effect.gen(function* () {
      const lines: Array<string> = [];
      yield* withBridge((socketPath) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* rejectedHello(socketPath, `${SECRET}-wrong`), "closed");
        }),
      ).pipe(
        Effect.provide(
          Logger.layer([Logger.make((entry) => lines.push(Logger.formatLogFmt.log(entry)))], {
            mergeWithExisting: false,
          }),
        ),
      );
      assert.isTrue(lines.some((line) => line.includes("credentials host rejected")));
      assert.isTrue(lines.some((line) => line.includes("secret mismatch")));
      for (const line of lines) assert.notInclude(line, SECRET);
    }),
  );

  it.live("refuses the right secret from a process Chrome did not start", () =>
    withBridge(
      (socketPath, bridge) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* rejectedHello(socketPath, SECRET), "closed");
          assert.deepStrictEqual(yield* bridge.send(request), { status: "extension_unavailable" });
        }),
      () => Promise.resolve(false),
    ),
  );

  it.live("the real peer check finds the connecting process and its parent", () => {
    const found: Array<ExtensionBridge.PeerProcess | null> = [];
    let child: NodeChildProcess.ChildProcess | null = null;
    return withBridge(
      (socketPath) =>
        Effect.gen(function* () {
          // A separate process says hello, as the native host does; its parent is this test.
          child = NodeChildProcess.spawn(process.execPath, [
            "-e",
            `const s=require("node:net").createConnection(${JSON.stringify(socketPath)},()=>s.write(${JSON.stringify(
              `${JSON.stringify({ type: "hello", version: 1, secret: SECRET })}\n`,
            )}));s.on("close",()=>process.exit(0));`,
          ]);
          yield* Effect.callback<void>((resume) => {
            child!.on("exit", () => resume(Effect.void));
          });
          assert.lengthOf(found, 1);
          assert.strictEqual(found[0]?.pid, child!.pid, "lsof found the connecting process");
          assert.strictEqual(found[0]?.parentPath, process.execPath);
        }),
      async (socket) => {
        const peer = await ExtensionBridge.peerProcess(socket);
        found.push(peer);
        return peer !== null && ExtensionBridge.isChromeExecutable(peer.parentPath);
      },
    );
  });

  it.live("lines that arrive with the hello are read once the host is accepted", () => {
    const frames: Array<ExtensionBridge.MirrorHostEvent> = [];
    let arrived = () => {};
    return withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        yield* bridge.onMirror((event) => {
          frames.push(event);
          if (event.type === "mirror_frame") arrived();
        });
        const frame: ExtensionBridge.MirrorHostEvent = {
          type: "mirror_frame",
          tabId: 3,
          jpeg: "AA==",
          url: "http://a.test",
          title: "A",
        };
        const socket = NodeNet.createConnection(socketPath, () =>
          socket.write(
            `${JSON.stringify({ type: "hello", version: 1, secret: SECRET })}\n${JSON.stringify(frame)}\n`,
          ),
        );
        yield* Effect.callback<void>((resume) => {
          arrived = () => resume(Effect.void);
        }).pipe(Effect.timeout("3 seconds"));
        assert.deepInclude(frames, frame);
        socket.destroy();
      }).pipe(Effect.scoped),
    );
  });

  it.effect("names the same Chrome executables as the native host's own launch check", () =>
    Effect.gen(function* () {
      const launch = new URL("../../../../harness-chrome-extension/host/launch.js", import.meta.url)
        .href;
      const host = (yield* Effect.promise(() => import(launch))) as {
        readonly chromeExecutables: (home: string) => ReadonlyArray<string>;
      };
      assert.deepStrictEqual(
        ExtensionBridge.chromeExecutables(NodeOS.homedir()),
        host.chromeExecutables(NodeOS.homedir()),
      );
    }),
  );

  it("reads the peer's pid from lsof's listing and knows Chrome's executable", () => {
    // Shapes as macOS lsof 4.91 prints them: our accepted socket, then every Unix socket.
    const own = "p100\nf13\nd0xdf67cd79ddad33bc\nn/tmp/run/credentials.sock\n";
    const all =
      "p100\nf12\nd0xbe92\nn/tmp/run/credentials.sock\nf13\nd0xdf67cd79ddad33bc\nn/tmp/run/credentials.sock\n" +
      "p100\nf17\nd0x32f0\nn->0xdf67cd79ddad33bc\np200\nf3\nd0x6be7\nn->0xdf67cd79ddad33bc\np300\nf0\nd0xb0b0\nn->0x32f0\n";
    const device = ExtensionBridge.socketDevice(own);
    assert.strictEqual(device, "0xdf67cd79ddad33bc");
    assert.strictEqual(ExtensionBridge.pidConnectedTo(all, device!, 100), 200);
    assert.isNull(ExtensionBridge.pidConnectedTo(all, "0xnone", 100));
    assert.isTrue(
      ExtensionBridge.isChromeExecutable(
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n",
      ),
    );
    assert.isFalse(ExtensionBridge.isChromeExecutable("/usr/local/bin/node"));
    assert.isFalse(ExtensionBridge.isChromeExecutable("/tmp/Google Chrome Helper"));
    // A copy named like Chrome anywhere else is not Chrome.
    assert.isFalse(ExtensionBridge.isChromeExecutable("/tmp/x/Google Chrome"));
    assert.isFalse(
      ExtensionBridge.isChromeExecutable("/tmp/Google Chrome.app/Contents/MacOS/Google Chrome"),
    );
  });
});

describe("ExtensionBridge with several Chrome profiles", () => {
  it.live("two browsers stay connected at once", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const events = yield* mirrorEvents(bridge);
        const first = yield* connectHost(socketPath, profileWith(1));
        const second = yield* connectHost(socketPath, profileWith(2));
        assert.deepStrictEqual(yield* bridge.send({ ...request, tabId: 1 }), FILLED);
        assert.deepStrictEqual(yield* bridge.send({ ...request, tabId: 2 }), FILLED);
        first.socket.destroy();
        second.socket.destroy();
        // One arrival and one departure for the two of them.
        assert.deepStrictEqual(yield* Queue.take(events), { type: "host", connected: true });
        assert.deepStrictEqual(yield* Queue.take(events), { type: "host", connected: false });
      }).pipe(Effect.scoped),
    ),
  );

  it.live("a password goes only to the browser that has the tab", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const other = yield* connectHost(socketPath, profileWith(1));
        const owner = yield* connectHost(socketPath, profileWith(7));
        assert.deepStrictEqual(yield* bridge.send({ ...request, tabId: 99 }), {
          status: "origin_mismatch",
        });
        assert.notInclude(owner.received(), SENTINEL, "a tab nobody has");

        assert.deepStrictEqual(yield* bridge.send(request), FILLED);
        assert.deepStrictEqual(owner.seen.at(-1)!.fields, [{ kind: "password", value: SENTINEL }]);
        // The other browser was asked about the tab and never saw the value.
        assert.deepInclude(other.seen.at(-1)!, { type: "fill", tabId: 7, fields: [] });
        assert.lengthOf(other.seen, 2);
        assert.notInclude(other.received(), SENTINEL);
      }),
    ),
  );

  it.live("two browsers that both claim the tab get nothing", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const hosts = [
          yield* connectHost(socketPath, profileWith(7)),
          // The same number on another page: that browser has the tab too.
          yield* connectHost(socketPath, () => ({
            type: "fill_result",
            status: "origin_mismatch",
          })),
        ];
        assert.deepStrictEqual(yield* bridge.send(request), { status: "origin_mismatch" });
        for (const host of hosts) {
          assert.lengthOf(host.seen, 1);
          assert.notInclude(host.received(), SENTINEL);
        }
      }),
    ),
  );

  it.effect("a browser that never answers holds up neither fills nor the live view", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const events = yield* mirrorEvents(bridge);
        const owner = yield* connectHost(socketPath, (message) => {
          const reply = profileWith(7)(message);
          // Tells the test that the server has read the answer before it.
          if (message.type === "fill") setImmediate(() => tell(owner, picture(7, "answered")));
          return reply;
        });
        const silent = yield* connectHost(socketPath, () => null);
        yield* Queue.take(events);

        const fill = yield* Effect.forkChild(bridge.send(request));
        assert.deepInclude(yield* Queue.take(events), { title: "answered" });
        yield* silent.seenReaches(1);
        yield* TestClock.adjust("2 seconds");
        assert.deepStrictEqual(yield* Fiber.join(fill), FILLED);
        assert.notInclude(silent.received(), SENTINEL);
        assert.deepInclude(yield* Queue.take(events), { title: "answered" });

        // Its answer after the limit changes nothing, now or for the next fill.
        tell(silent, { type: "fill_result", id: silent.seen[0]!.id, status: "field_not_found" });
        assert.isTrue(yield* bridge.mirror({ type: "mirror_start", tabId: 7 }));
        assert.deepStrictEqual(yield* Queue.take(events), picture(7));
      }).pipe(Effect.scoped),
    ),
  );

  it.live("a process Chrome did not start is refused beside a real browser", () => {
    const answers = [true, false];
    return withBridge(
      (socketPath, bridge) =>
        Effect.gen(function* () {
          const real = yield* connectHost(socketPath, profileWith(7));
          assert.strictEqual(yield* rejectedHello(socketPath, SECRET), "closed");
          assert.deepStrictEqual(yield* bridge.send(request), FILLED);
          assert.lengthOf(real.seen, 1, "the only browser is not asked first");
        }),
      () => Promise.resolve(answers.shift()!),
    );
  });

  it.live("the live view follows the browser that has the tab", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const events = yield* mirrorEvents(bridge);
        const first = yield* connectHost(socketPath, profileWith(1));
        const second = yield* connectHost(socketPath, profileWith(2));
        yield* Queue.take(events);

        assert.isTrue(yield* bridge.mirror({ type: "mirror_start", tabId: 1 }));
        assert.deepStrictEqual(yield* Queue.take(events), picture(1));
        yield* second.seenReaches(2);
        assert.isTrue(yield* bridge.mirror({ type: "mirror_start", tabId: 2 }));
        assert.deepStrictEqual(yield* Queue.take(events), picture(2));
        yield* first.seenReaches(3);
        assert.deepStrictEqual(first.seen, [
          { type: "mirror_start", tabId: 1 },
          { type: "mirror_start", tabId: 2 },
          { type: "mirror_stop" },
        ]);
        assert.deepStrictEqual(second.seen, [
          { type: "mirror_start", tabId: 1 },
          { type: "mirror_stop" },
          { type: "mirror_start", tabId: 2 },
        ]);

        tell(second, tabState(2, "closed"));
        assert.deepStrictEqual(yield* Queue.take(events), tabState(2, "closed"));
        // No browser has it: said once, when the last of them has answered.
        assert.isTrue(yield* bridge.mirror({ type: "mirror_start", tabId: 3 }));
        assert.deepStrictEqual(yield* Queue.take(events), tabState(3, "closed"));
        assert.isTrue(yield* bridge.mirror({ type: "mirror_start", tabId: 1 }));
        assert.deepStrictEqual(yield* Queue.take(events), picture(1));
      }).pipe(Effect.scoped),
    ),
  );

  it.live("a late picture of the tab before changes nothing", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const events = yield* mirrorEvents(bridge);
        const before = yield* connectHost(socketPath, profileWith(1));
        const now = yield* connectHost(socketPath, (message) =>
          message.type === "fill" ? profileWith(2)(message) : null,
        );
        yield* Queue.take(events);
        yield* bridge.mirror({ type: "mirror_start", tabId: 1 });
        assert.deepStrictEqual(yield* Queue.take(events), picture(1));

        yield* bridge.mirror({ type: "mirror_start", tabId: 2 });
        tell(before, picture(1, "late"));
        // The fill's answers come after the late picture, so the server has read it.
        assert.deepStrictEqual(yield* bridge.send({ ...request, tabId: 2 }), FILLED);
        tell(now, picture(2));
        assert.deepStrictEqual(yield* Queue.take(events), picture(2));
      }).pipe(Effect.scoped),
    ),
  );

  it.live("closing one browser leaves the other's view and fills working", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const events = yield* mirrorEvents(bridge);
        const watched = yield* connectHost(socketPath, profileWith(1));
        const closing = yield* connectHost(socketPath, (message) =>
          (message.fields as ReadonlyArray<unknown> | undefined)?.length === 1
            ? null
            : profileWith(2)(message),
        );
        yield* Queue.take(events);
        yield* bridge.mirror({ type: "mirror_start", tabId: 1 });
        assert.deepStrictEqual(yield* Queue.take(events), picture(1));
        // start, stop, the question about the tab, the values.
        const ownFill = yield* Effect.forkChild(bridge.send({ ...request, tabId: 2 }));
        yield* closing.seenReaches(4);
        closing.socket.destroy();
        assert.deepStrictEqual(yield* Fiber.join(ownFill), { status: "extension_unavailable" });

        tell(watched, picture(1, "still live"));
        assert.deepStrictEqual(yield* Queue.take(events), picture(1, "still live"));
        assert.deepStrictEqual(yield* bridge.send({ ...request, tabId: 1 }), FILLED);

        // A browser that never said whether it has the tab leaves: the other's "closed" counts.
        const quiet = yield* connectHost(socketPath, (message) =>
          message.type === "fill" ? profileWith()(message) : null,
        );
        yield* bridge.mirror({ type: "mirror_start", tabId: 3 });
        // The fill's answers come after "closed", so the server has read it.
        assert.deepStrictEqual(yield* bridge.send({ ...request, tabId: 1 }), FILLED);
        assert.strictEqual(yield* Queue.size(events), 0);
        quiet.socket.destroy();
        assert.deepStrictEqual(yield* Queue.take(events), tabState(3, "closed"));
      }).pipe(Effect.scoped),
    ),
  );

  it.live("the live view goes on when the watched browser reconnects", () =>
    withBridge((socketPath, bridge) =>
      Effect.gen(function* () {
        const events = yield* mirrorEvents(bridge);
        yield* connectHost(socketPath, profileWith(2));
        const watched = yield* connectHost(socketPath, profileWith(1));
        yield* Queue.take(events);
        yield* bridge.mirror({ type: "mirror_start", tabId: 1 });
        assert.deepStrictEqual(yield* Queue.take(events), picture(1));

        watched.socket.destroy();
        assert.deepStrictEqual(yield* Queue.take(events), tabState(1, "paused"));
        const back = yield* connectHost(socketPath, profileWith(1));
        assert.deepStrictEqual(yield* Queue.take(events), picture(1));

        // Nobody watches any more: a browser that comes now is asked for nothing.
        yield* bridge.mirror({ type: "mirror_stop" });
        back.socket.destroy();
        const later = yield* connectHost(socketPath, profileWith(1));
        assert.deepStrictEqual(yield* bridge.send({ ...request, tabId: 1 }), FILLED);
        assert.isFalse(later.seen.some((message) => message.type === "mirror_start"));
      }).pipe(Effect.scoped),
    ),
  );
});
