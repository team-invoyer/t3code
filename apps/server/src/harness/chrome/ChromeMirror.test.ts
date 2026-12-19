import { assert, describe, it } from "@effect/vitest";
import type { ChromeMirrorEvent } from "@t3tools/contracts/harnessChrome";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import {
  ExtensionBridge,
  type MirrorCommand,
  type MirrorHostEvent,
} from "../credentials/extensionBridge.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import * as ChromeMirror from "./ChromeMirror.ts";

function fakeBridge() {
  const commands: MirrorCommand[] = [];
  const listeners = new Set<(event: MirrorHostEvent) => void>();
  let connected = true;
  const bridge = ExtensionBridge.of({
    send: () => Effect.succeed({ status: "extension_unavailable" }),
    mirror: (command) =>
      Effect.sync(() => {
        if (connected) commands.push(command);
        return connected;
      }),
    onMirror: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => listeners.add(listener)),
        () => Effect.sync(() => listeners.delete(listener)),
      ).pipe(Effect.asVoid),
  });
  return {
    bridge,
    commands,
    emit: (event: MirrorHostEvent) => listeners.forEach((listener) => listener(event)),
    setConnected: (value: boolean) => (connected = value),
    layer: ChromeMirror.layer.pipe(
      Layer.provide(Layer.succeed(ExtensionBridge, bridge)),
      Layer.provideMerge(baseLayer("harness-chrome-mirror-")),
    ),
  };
}

const frame = (tabId: number, jpeg = "QUJD", url = "https://shop.test/a?token=x#y") =>
  ({ type: "mirror_frame", tabId, jpeg, url, title: "Order" }) as const;

/** Runs the watch into a queue the test reads; interrupting the fiber is the client leaving. */
const watching = (tabId: number) =>
  Effect.gen(function* () {
    const mirror = yield* ChromeMirror.ChromeMirror;
    const seen = yield* Queue.unbounded<ChromeMirrorEvent>();
    const fiber = yield* mirror.watch(tabId).pipe(
      Stream.runForEach((event) => Queue.offer(seen, event)),
      Effect.forkChild,
    );
    yield* Effect.yieldNow;
    return { seen, fiber };
  });

describe("ChromeMirror", () => {
  it.effect("sends nothing to the extension while nobody watches", () => {
    const fake = fakeBridge();
    return Effect.gen(function* () {
      yield* ChromeMirror.ChromeMirror;
      fake.emit(frame(7));
      assert.deepStrictEqual(fake.commands, []);
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("starts on the first viewer, stops when the last one leaves", () => {
    const fake = fakeBridge();
    return Effect.gen(function* () {
      const a = yield* watching(7);
      const b = yield* watching(7);
      assert.deepStrictEqual(fake.commands, [{ type: "mirror_start", tabId: 7 }]);
      yield* Fiber.interrupt(a.fiber);
      assert.deepStrictEqual(fake.commands, [{ type: "mirror_start", tabId: 7 }]);
      yield* Fiber.interrupt(b.fiber);
      assert.deepStrictEqual(fake.commands, [
        { type: "mirror_start", tabId: 7 },
        { type: "mirror_stop" },
      ]);
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect(
    "streams only image, origin + path and title; a late viewer gets the latest frame",
    () => {
      const fake = fakeBridge();
      return Effect.gen(function* () {
        const a = yield* watching(7);
        fake.emit({ ...frame(7), cookie: "s3cret" } as MirrorHostEvent);
        const first = yield* Queue.take(a.seen);
        assert.deepStrictEqual(first, {
          _tag: "frame",
          jpeg: "QUJD",
          url: "https://shop.test/a",
          title: "Order",
        });
        assert.notInclude(JSON.stringify(first), "token");
        assert.notInclude(JSON.stringify(first), "s3cret");
        const late = yield* watching(7);
        assert.deepStrictEqual(yield* Queue.take(late.seen), first);
      }).pipe(Effect.provide(fake.layer));
    },
  );

  it.effect("drops frames that are not base64 and frames for other tabs", () => {
    const fake = fakeBridge();
    return Effect.gen(function* () {
      const a = yield* watching(7);
      fake.emit(frame(7, "<script>"));
      fake.emit(frame(8));
      fake.emit({ type: "mirror_state", tabId: 7, state: "paused" });
      assert.deepStrictEqual(yield* Queue.take(a.seen), { _tag: "state", state: "paused" });
      assert.strictEqual(yield* Queue.size(a.seen), 0);
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("says unavailable without a host and restarts when the host comes back", () => {
    const fake = fakeBridge();
    fake.setConnected(false);
    return Effect.gen(function* () {
      const a = yield* watching(7);
      assert.deepStrictEqual(yield* Queue.take(a.seen), { _tag: "state", state: "unavailable" });
      fake.setConnected(true);
      fake.emit({ type: "host", connected: true });
      yield* Effect.yieldNow;
      assert.deepStrictEqual(fake.commands, [{ type: "mirror_start", tabId: 7 }]);
      fake.emit({ type: "host", connected: false });
      assert.deepStrictEqual(yield* Queue.take(a.seen), { _tag: "state", state: "unavailable" });
    }).pipe(Effect.provide(fake.layer));
  });

  it.effect("misses the host only once it has said hello, also after a restart", () => {
    const fake = fakeBridge();
    const mirrorLayer = ChromeMirror.layer.pipe(
      Layer.provide(Layer.succeed(ExtensionBridge, fake.bridge)),
    );
    const missing = ChromeMirror.ChromeMirror.use((mirror) => mirror.hostMissing);
    return Effect.gen(function* () {
      // A Mac where the extension was never installed has nothing to miss.
      assert.isFalse(yield* missing.pipe(Effect.provide(mirrorLayer)));
      yield* Effect.gen(function* () {
        const mirror = yield* ChromeMirror.ChromeMirror;
        fake.emit({ type: "host", connected: true });
        assert.isFalse(yield* mirror.hostMissing);
        fake.emit({ type: "host", connected: false });
        assert.isTrue(yield* mirror.hostMissing);
      }).pipe(Effect.provide(mirrorLayer));
      // A restart starts with no host connected and remembers the hello.
      assert.isTrue(yield* missing.pipe(Effect.provide(mirrorLayer)));
    }).pipe(Effect.provide(baseLayer("harness-chrome-seen-")));
  });

  it.effect("mirrors the newest watched tab and pauses the other", () => {
    const fake = fakeBridge();
    return Effect.gen(function* () {
      const a = yield* watching(7);
      const b = yield* watching(9);
      assert.deepStrictEqual(yield* Queue.take(a.seen), { _tag: "state", state: "paused" });
      yield* Fiber.interrupt(b.fiber);
      assert.deepStrictEqual(fake.commands, [
        { type: "mirror_start", tabId: 7 },
        { type: "mirror_start", tabId: 9 },
        { type: "mirror_start", tabId: 7 },
      ]);
    }).pipe(Effect.provide(fake.layer));
  });
});

describe("pageAddress", () => {
  it("keeps origin and path only", () => {
    assert.strictEqual(
      ChromeMirror.pageAddress("https://a.test:8443/x?session=1#f"),
      "https://a.test:8443/x",
    );
    assert.strictEqual(ChromeMirror.pageAddress("nope"), "");
  });
});
