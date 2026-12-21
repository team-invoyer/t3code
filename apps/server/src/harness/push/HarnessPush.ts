import { HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";

import { jsonState, type HarnessStateError } from "../units/jsonState.ts";
import { OwnerNotices } from "../waiting/OwnerNotices.ts";
import {
  type ApnsConfig,
  apnsJwt,
  apnsOutcome,
  apnsRequest,
  type FcmServiceAccount,
  fcmOutcome,
  fcmRequest,
  fcmTokenRequest,
  type PushAlert,
  GOOGLE_TOKEN_URL,
  PushTransport,
  PushTransportError,
  type SendOutcome,
} from "./senders.ts";

// Phone alerts from this host. Devices are stored per host; each alert goes once to each device
// whose platform has a key; a device whose token is dead is dropped.

export interface PushConfig {
  readonly apns: ApnsConfig | null;
  readonly fcm: FcmServiceAccount | null;
}

const DeviceSchema = Schema.Struct({ device: HarnessPushDevice, registeredAt: Schema.String });
const StateSchema = Schema.Struct({ devices: Schema.Array(DeviceSchema) });
type State = typeof StateSchema.Type;

/** The owner's phones and tablets; older ones go when more register. */
const MAX_DEVICES = 20;
/** Apple refuses a provider token older than an hour and a new one more often than every 20 minutes. */
const APNS_JWT_SECONDS = 50 * 60;

export const PUSH_OFF_TOPIC = "push:off";

const accessTokenOf = (body: string) => {
  try {
    const parsed = JSON.parse(body) as { access_token?: unknown; expires_in?: unknown };
    return typeof parsed.access_token === "string"
      ? {
          access_token: parsed.access_token,
          expires_in: typeof parsed.expires_in === "number" ? parsed.expires_in : 3600,
        }
      : null;
  } catch {
    return null;
  }
};

export class HarnessPush extends Context.Service<
  HarnessPush,
  {
    /** Whether alerts reach it now: false while its platform has no key on this host. */
    readonly register: (device: HarnessPushDevice) => Effect.Effect<boolean, HarnessStateError>;
    readonly unregister: (token: string) => Effect.Effect<void, HarnessStateError>;
    /** Queues the alert and returns; a failed send is logged, never the caller's error. */
    readonly alert: (alert: PushAlert) => Effect.Effect<void>;
    /** Waits until every queued alert was sent or given up. */
    readonly drain: Effect.Effect<void>;
  }
>()("t3/harness/push/HarnessPush") {}

export interface PushSources {
  /** Read for every alert, so a key added in settings takes effect without a restart. */
  readonly config: Effect.Effect<PushConfig>;
  readonly environmentId: Effect.Effect<string>;
}

const make = Effect.fn("HarnessPush.make")(function* (input: PushSources) {
  const transport = yield* PushTransport;
  const notices = yield* OwnerNotices;
  const store = yield* jsonState("harness-push-devices.json", StateSchema, {
    devices: [],
  } as State);
  const apnsToken = yield* Ref.make<{ key: string; jwt: string; at: number } | null>(null);
  const fcmToken = yield* Ref.make<{ key: string; token: string; until: number } | null>(null);
  const nowSeconds = Effect.map(Clock.currentTimeMillis, (millis) => Math.floor(millis / 1000));

  const removeToken = (token: string) =>
    store.update((state) =>
      Effect.succeed([
        undefined,
        state.devices.some((entry) => entry.device.token === token)
          ? { devices: state.devices.filter((entry) => entry.device.token !== token) }
          : state,
      ] as const),
    );

  const jwtFor = Effect.fn("HarnessPush.apnsJwt")(function* (config: ApnsConfig) {
    const now = yield* nowSeconds;
    const key = `${config.teamId}:${config.keyId}`;
    const cached = yield* Ref.get(apnsToken);
    if (cached !== null && cached.key === key && now - cached.at < APNS_JWT_SECONDS) {
      return cached.jwt;
    }
    const jwt = apnsJwt(config, now);
    yield* Ref.set(apnsToken, { key, jwt, at: now });
    return jwt;
  });

  const accessTokenFor = Effect.fn("HarnessPush.fcmAccessToken")(function* (
    account: FcmServiceAccount,
  ) {
    const now = yield* nowSeconds;
    const cached = yield* Ref.get(fcmToken);
    if (cached !== null && cached.key === account.clientEmail && now < cached.until) {
      return cached.token;
    }
    const response = yield* transport.send(fcmTokenRequest(account, now));
    const parsed = response.status === 200 ? accessTokenOf(response.body) : null;
    if (parsed === null) {
      return yield* new PushTransportError({
        url: GOOGLE_TOKEN_URL,
        detail: `Google refused the service account (${response.status}).`,
      });
    }
    yield* Ref.set(fcmToken, {
      key: account.clientEmail,
      token: parsed.access_token,
      until: now + parsed.expires_in - 60,
    });
    return parsed.access_token;
  });

  const sendTo = Effect.fn("HarnessPush.sendTo")(function* (
    device: HarnessPushDevice,
    alert: PushAlert,
    config: PushConfig,
    environmentId: string,
  ) {
    let outcome: SendOutcome;
    if (device.platform === "ios") {
      if (config.apns === null) return;
      const apns = config.apns;
      const jwt = yield* jwtFor(apns);
      outcome = apnsOutcome(
        yield* transport.send(apnsRequest({ config: apns, jwt, device, alert, environmentId })),
      );
      if (outcome === "reauth") yield* Ref.set(apnsToken, null);
    } else {
      if (config.fcm === null) return;
      const account = config.fcm;
      const accessToken = yield* accessTokenFor(account);
      outcome = fcmOutcome(
        yield* transport.send(
          fcmRequest({ account, accessToken, token: device.token, alert, environmentId }),
        ),
      );
      if (outcome === "reauth") yield* Ref.set(fcmToken, null);
    }
    if (outcome === "drop") {
      yield* removeToken(device.token);
      yield* Effect.logInfo("Resolver push: dropped a device whose token is gone", {
        platform: device.platform,
      });
    } else if (outcome !== "sent") {
      yield* Effect.logWarning("Resolver push not delivered", {
        platform: device.platform,
        outcome,
      });
    }
  });

  /** A Waiting-on-you hint while a registered phone's platform has no key on this host. */
  const hint = Effect.fn("HarnessPush.hint")(function* (
    devices: ReadonlyArray<HarnessPushDevice>,
    config: PushConfig,
  ) {
    const missing = [
      ...(config.apns === null && devices.some((d) => d.platform === "ios")
        ? ["an APNs key for iPhone (HARNESS_APNS_KEY_ID, _TEAM_ID, _BUNDLE_ID, _KEY_PATH)"]
        : []),
      ...(config.fcm === null && devices.some((d) => d.platform === "android")
        ? ["an FCM service account for Android (HARNESS_FCM_SERVICE_ACCOUNT_PATH)"]
        : []),
    ];
    const shown = (yield* notices.list()).some((notice) => notice.id === PUSH_OFF_TOPIC);
    if (missing.length === 0) {
      if (shown) yield* notices.withdraw(PUSH_OFF_TOPIC);
      return;
    }
    if (shown) return;
    yield* notices.put({
      topic: PUSH_OFF_TOPIC,
      title: "Phone alerts are off",
      body: `A phone registered for alerts, but this host has no ${missing.join(" and no ")}. Set them in Resolver settings or the environment.`,
      threadId: null,
    });
  });

  const devicesNow = store.read.pipe(
    Effect.map((state) => state.devices.map((entry) => entry.device)),
  );

  const deliver = Effect.fn("HarnessPush.deliver")(
    function* (alert: PushAlert) {
      const devices = yield* devicesNow;
      if (devices.length === 0) return;
      const config = yield* input.config;
      yield* hint(devices, config).pipe(
        Effect.catch((error) => Effect.logWarning("Resolver push hint not updated", { error })),
      );
      const environmentId = yield* input.environmentId;
      yield* Effect.forEach(
        devices,
        (device) =>
          sendTo(device, alert, config, environmentId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Resolver push send failed", {
                platform: device.platform,
                cause,
              }),
            ),
          ),
        // One at a time: parallel sends would sign two APNs tokens at once, and Apple refuses a
        // provider token that changes more often than every 20 minutes.
        { discard: true },
      );
    },
    Effect.catchCause((cause) => Effect.logWarning("Resolver push alert failed", { cause })),
  );
  const worker = yield* makeDrainableWorker(deliver);

  return HarnessPush.of({
    register: Effect.fn("HarnessPush.register")(function* (device) {
      const registeredAt = DateTime.formatIso(yield* DateTime.now);
      yield* store.update((state) =>
        Effect.succeed([
          undefined,
          {
            devices: [
              ...state.devices.filter((entry) => entry.device.token !== device.token),
              { device, registeredAt },
            ].slice(-MAX_DEVICES),
          },
        ] as const),
      );
      const config = yield* input.config;
      yield* hint(yield* devicesNow, config).pipe(
        Effect.catch((error) => Effect.logWarning("Resolver push hint not updated", { error })),
      );
      return device.platform === "ios" ? config.apns !== null : config.fcm !== null;
    }),
    unregister: Effect.fn("HarnessPush.unregister")(function* (token) {
      yield* removeToken(token);
      const config = yield* input.config;
      yield* hint(yield* devicesNow, config).pipe(
        Effect.catch((error) => Effect.logWarning("Resolver push hint not updated", { error })),
      );
    }),
    alert: Effect.fn("HarnessPush.alert")(function* (alert) {
      yield* worker.enqueue(alert);
    }),
    drain: worker.drain,
  });
});

export const layer = (input: PushSources) => Layer.effect(HarnessPush, make(input));
