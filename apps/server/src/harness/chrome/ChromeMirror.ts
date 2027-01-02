import type { ChromeMirrorEvent } from "@t3tools/contracts/harnessChrome";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ExtensionBridge, type MirrorHostEvent } from "../credentials/extensionBridge.ts";
import { jsonState } from "../units/jsonState.ts";

// U22 contract v3 mirror. The extension captures only while someone watches: the first viewer of
// a tab starts it, the last one leaving stops it. Only the latest event per tab is kept.

export class ChromeMirror extends Context.Service<
  ChromeMirror,
  {
    readonly watch: (tabId: number) => Stream.Stream<ChromeMirrorEvent>;
    /** The native host said hello on this Mac once and is not connected now. */
    readonly hostMissing: Effect.Effect<boolean>;
    /** Whether the native host is connected, each time it comes or goes from now on. */
    readonly hostChanges: Stream.Stream<boolean>;
  }
>()("t3/harness/chrome/ChromeMirror") {}

type Viewer = Queue.Queue<ChromeMirrorEvent, Cause.Done>;

const SeenSchema = Schema.Struct({ seen: Schema.Boolean });

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const UNAVAILABLE: ChromeMirrorEvent = { _tag: "state", state: "unavailable" };
const PAUSED: ChromeMirrorEvent = { _tag: "state", state: "paused" };

/** Origin + path only, whatever the host sent: query strings and fragments carry tokens. */
export const pageAddress = (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.origin === "null"
      ? `${parsed.protocol}${parsed.pathname}`
      : `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "";
  }
};

/** Rebuilds the event from known fields, so nothing else the host sends reaches a client. */
const toClientEvent = (
  event: Exclude<MirrorHostEvent, { type: "host" }>,
): ChromeMirrorEvent | null =>
  event.type === "mirror_state"
    ? { _tag: "state", state: event.state }
    : BASE64.test(event.jpeg)
      ? {
          _tag: "frame",
          jpeg: event.jpeg,
          url: pageAddress(event.url),
          title: event.title.slice(0, 300),
        }
      : null;

export const layer = Layer.effect(
  ChromeMirror,
  Effect.gen(function* () {
    const bridge = yield* ExtensionBridge;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const viewers = new Map<number, Set<Viewer>>();
    const latest = new Map<number, ChromeMirrorEvent>();
    /** The one tab the extension mirrors (Chrome allows 2 captures a second in all). */
    let mirrored: number | null = null;
    let hostConnected = false;
    const hostChanges = yield* PubSub.unbounded<boolean>();
    // Only a Mac whose host said hello once misses it; one without the extension has no setup gap.
    const seenStore = yield* jsonState("harness-chrome-host.json", SeenSchema, { seen: false });
    let hostSeen = yield* seenStore.read.pipe(
      Effect.map((state) => state.seen),
      Effect.catch((error) =>
        Effect.logWarning("Resolver Chrome host flag unreadable", { error }).pipe(Effect.as(false)),
      ),
    );
    let saving: Fiber.Fiber<unknown> | null = null;

    const publish = (tabId: number, event: ChromeMirrorEvent) => {
      latest.set(tabId, event);
      for (const viewer of viewers.get(tabId) ?? []) Queue.offerUnsafe(viewer, event);
    };

    const startMirror = Effect.fn("ChromeMirror.start")(function* (tabId: number) {
      const previous = mirrored;
      mirrored = tabId;
      if (previous !== null && previous !== tabId) publish(previous, PAUSED);
      const sent = yield* bridge.mirror({ type: "mirror_start", tabId });
      if (!sent) publish(tabId, UNAVAILABLE);
    });

    yield* bridge.onMirror((event) => {
      if (event.type === "host") {
        hostConnected = event.connected;
        if (event.connected && !hostSeen) {
          hostSeen = true;
          saving = runFork(
            seenStore
              .update(() => Effect.succeed([undefined, { seen: true }] as const))
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Resolver Chrome host flag not saved", { error }),
                ),
              ),
          );
        }
        PubSub.publishUnsafe(hostChanges, event.connected);
        if (!event.connected) {
          for (const tabId of viewers.keys()) publish(tabId, UNAVAILABLE);
        } else if (mirrored !== null) {
          runFork(startMirror(mirrored));
        }
        return;
      }
      if (event.tabId !== mirrored) return;
      const clientEvent = toClientEvent(event);
      if (clientEvent !== null) publish(event.tabId, clientEvent);
    });

    const join = Effect.fn("ChromeMirror.join")(function* (tabId: number, viewer: Viewer) {
      const tabViewers = viewers.get(tabId) ?? new Set<Viewer>();
      viewers.set(tabId, tabViewers);
      tabViewers.add(viewer);
      const cached = latest.get(tabId);
      if (cached !== undefined) Queue.offerUnsafe(viewer, cached);
      // The newest watcher's tab is the one mirrored.
      if (mirrored !== tabId) yield* startMirror(tabId);
    });

    const leave = Effect.fn("ChromeMirror.leave")(function* (tabId: number, viewer: Viewer) {
      const tabViewers = viewers.get(tabId);
      tabViewers?.delete(viewer);
      if (tabViewers === undefined || tabViewers.size > 0) return;
      viewers.delete(tabId);
      latest.delete(tabId);
      if (mirrored !== tabId) return;
      const next = [...viewers.keys()].at(-1);
      if (next === undefined) {
        mirrored = null;
        yield* bridge.mirror({ type: "mirror_stop" });
      } else {
        yield* startMirror(next);
      }
    });

    const watch = (tabId: number) =>
      Stream.callback<ChromeMirrorEvent>(
        (queue) => Effect.acquireRelease(join(tabId, queue), () => leave(tabId, queue)),
        // A slow client skips frames instead of piling them up.
        { bufferSize: 2, strategy: "sliding" },
      );

    const saved = Effect.suspend(() => (saving === null ? Effect.void : Fiber.await(saving)));
    yield* Effect.addFinalizer(() => saved);
    const hostMissing = saved.pipe(Effect.map(() => hostSeen && !hostConnected));

    return ChromeMirror.of({
      watch,
      hostMissing,
      hostChanges: Stream.fromPubSub(hostChanges),
    });
  }),
);
