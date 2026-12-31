/**
 * Harness phone alerts: a paired phone registers its APNs or FCM token with this host, which
 * sends the alerts itself. Owner devices only (`access:write`): a registered token receives the
 * host's ticket codes and session titles.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope } from "./auth.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const HARNESS_PUSH_WS_METHODS = {
  register: "harnessPush.register",
  unregister: "harnessPush.unregister",
} as const;

/**
 * Ends the alerts of the phone that holds this token, for a phone that has removed the computer and
 * with it its sign-in: a POST of `HarnessPushLeave`, answered 204 whether the token is known or not.
 */
export const HARNESS_PUSH_LEAVE_PATH = "/api/harness/push/leave";

export const HARNESS_PUSH_RPC_SCOPES = {
  [HARNESS_PUSH_WS_METHODS.register]: AuthAccessWriteScope,
  [HARNESS_PUSH_WS_METHODS.unregister]: AuthAccessWriteScope,
} as const;

const Token = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));

export const HarnessPushLeave = Schema.Struct({ token: Token });

export const HarnessPushDevice = Schema.Union([
  Schema.Struct({
    platform: Schema.Literal("ios"),
    token: Token,
    /** The app's `aps-environment`: development builds get sandbox tokens. */
    apnsEnvironment: Schema.Literals(["development", "production"]),
  }),
  Schema.Struct({ platform: Schema.Literal("android"), token: Token }),
]);
export type HarnessPushDevice = typeof HarnessPushDevice.Type;

export const HarnessPushRegisterResult = Schema.Struct({
  /** False while the host has no APNs or FCM key for this platform: no alert is sent yet. */
  sending: Schema.Boolean,
});
export type HarnessPushRegisterResult = typeof HarnessPushRegisterResult.Type;

export class HarnessPushError extends Schema.TaggedError<HarnessPushError>()("HarnessPushError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return `Phone alerts failed: ${this.detail}`;
  }
}

export const HarnessPushRpcs = RpcGroup.make(
  Rpc.make(HARNESS_PUSH_WS_METHODS.register, {
    payload: HarnessPushDevice,
    success: HarnessPushRegisterResult,
    error: HarnessPushError,
  }),
  Rpc.make(HARNESS_PUSH_WS_METHODS.unregister, {
    payload: Schema.Struct({ token: Token }),
    error: HarnessPushError,
  }),
);
