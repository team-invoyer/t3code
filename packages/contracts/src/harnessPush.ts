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
 * Ends the one registration that was made with this key, for a phone that has removed the computer
 * and with it its sign-in: a POST of `HarnessPushLeave`, answered 204 whether the key is known or
 * not. The phone's token is never sent for this.
 */
export const HARNESS_PUSH_LEAVE_PATH = "/api/harness/push/leave";

export const HARNESS_PUSH_RPC_SCOPES = {
  [HARNESS_PUSH_WS_METHODS.register]: AuthAccessWriteScope,
  [HARNESS_PUSH_WS_METHODS.unregister]: AuthAccessWriteScope,
} as const;

const Token = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));

/**
 * 32 random bytes in lower-case hex, which the phone makes for this one computer and keeps with it.
 * The host keeps only their hash.
 */
export const HarnessPushLeaveKey = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const HarnessPushLeave = Schema.Struct({ leaveKey: HarnessPushLeaveKey });

const Ios = Schema.Struct({
  platform: Schema.Literal("ios"),
  token: Token,
  /** The app's `aps-environment`: development builds get sandbox tokens. */
  apnsEnvironment: Schema.Literals(["development", "production"]),
});
const Android = Schema.Struct({ platform: Schema.Literal("android"), token: Token });
export const HarnessPushDevice = Schema.Union([Ios, Android]);
export type HarnessPushDevice = typeof HarnessPushDevice.Type;

/** Absent from an app of before the key: such a phone ends its alerts only while it is signed in. */
const Leaves = { leaveKey: Schema.optionalKey(HarnessPushLeaveKey) };
export const HarnessPushRegister = Schema.Union([
  Schema.Struct({ ...Ios.fields, ...Leaves }),
  Schema.Struct({ ...Android.fields, ...Leaves }),
]);
export type HarnessPushRegister = typeof HarnessPushRegister.Type;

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
    payload: HarnessPushRegister,
    success: HarnessPushRegisterResult,
    error: HarnessPushError,
  }),
  Rpc.make(HARNESS_PUSH_WS_METHODS.unregister, {
    payload: Schema.Struct({ token: Token }),
    error: HarnessPushError,
  }),
);
