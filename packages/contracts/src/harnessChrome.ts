/**
 * Harness smoke runs: a view-only mirror of the owner's real headed Chrome tab (U22 contract v3).
 * Frames flow only while a client watches. Owner devices only: the frames show the owner's
 * browser, so the stream needs `access:write`, which agent MCP sessions and guests never hold.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope } from "./auth.ts";

export const HARNESS_CHROME_WS_METHODS = {
  mirror: "harnessChrome.mirror",
} as const;

export const HARNESS_CHROME_RPC_SCOPES = {
  [HARNESS_CHROME_WS_METHODS.mirror]: AuthAccessWriteScope,
} as const;

export const ChromeMirrorInput = Schema.Struct({ tabId: Schema.Int });
export type ChromeMirrorInput = typeof ChromeMirrorInput.Type;

/** A captured frame: the image and where the tab is. `url` is origin + path, never query or hash. */
export const ChromeMirrorFrame = Schema.TaggedStruct("frame", {
  jpeg: Schema.String,
  url: Schema.String,
  title: Schema.String,
});
export type ChromeMirrorFrame = typeof ChromeMirrorFrame.Type;

/**
 * `paused`: the tab is not the active tab of its window, or the window is minimized.
 * `closed`: the tab is gone. `unavailable`: no Harness extension connected.
 */
export const ChromeMirrorState = Schema.TaggedStruct("state", {
  state: Schema.Literals(["paused", "closed", "unavailable"]),
});
export type ChromeMirrorState = typeof ChromeMirrorState.Type;

export const ChromeMirrorEvent = Schema.Union([ChromeMirrorFrame, ChromeMirrorState]);
export type ChromeMirrorEvent = typeof ChromeMirrorEvent.Type;

export const HarnessChromeRpcs = RpcGroup.make(
  Rpc.make(HARNESS_CHROME_WS_METHODS.mirror, {
    payload: ChromeMirrorInput,
    success: ChromeMirrorEvent,
    stream: true,
  }),
);
