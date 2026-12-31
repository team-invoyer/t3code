// oxlint-disable effecttsgo/node-builtin-import -- a leave key is kept as a plain synchronous sha256 of it.
import * as NodeCrypto from "node:crypto";

import { HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { jsonState, type HarnessStateError } from "../units/jsonState.ts";
import { OwnerNotices } from "../waiting/OwnerNotices.ts";
import {
  type ApnsConfig,
  apnsJwt,
  apnsOutcome,
  apnsReason,
  apnsRequest,
  type FcmServiceAccount,
  fcmOutcome,
  fcmRequest,
  fcmTokenRequest,
  type PushAlert,
  GOOGLE_TOKEN_URL,
  PushTransport,
  PushTransportError,
  refusesToken,
  type SendOutcome,
} from "./senders.ts";

// Phone alerts from this host. Devices are stored per host; each alert goes once to each device
// whose platform has a key; a device whose token is dead is dropped. What keeps alerts from going
// out, a missing or a refused key, is one notice under Waiting on you.

export interface PushConfig {
  readonly apns: ApnsConfig | null;
  readonly fcm: FcmServiceAccount | null;
  /** The platforms whose key is not used, since its file lies outside `KEYS_FOLDER`. */
  readonly misplaced?: ReadonlyArray<HarnessPushDevice["platform"]>;
}

const hashOf = (leaveKey: string) => NodeCrypto.createHash("sha256").update(leaveKey).digest("hex");

const hasKey = (config: PushConfig, device: HarnessPushDevice) =>
  device.platform === "ios" ? config.apns !== null : config.fcm !== null;

const DeviceSchema = Schema.Struct({
  device: HarnessPushDevice,
  registeredAt: Schema.String,
  /** The session that registered it. Absent from before it was kept: such a phone does it again. */
  sessionId: Schema.optionalKey(Schema.String),
  /** Of the key that ends it, see `HarnessPushLeaveKey`. */
  leaveHash: Schema.optionalKey(Schema.String),
});
type Registration = typeof DeviceSchema.Type;
const StateSchema = Schema.Struct({
  devices: Schema.Array(DeviceSchema),
  /** Why alerts do not go out, as the owner was told; also after the notice was dismissed. */
  told: Schema.optionalKey(Schema.String),
});
type State = typeof StateSchema.Type;

/** The owner's phones and tablets; older ones go when more register. */
const MAX_DEVICES = 20;
/** Without a sign of a phone for so long it is lost, sold or in a drawer. */
const SILENT = Duration.toMillis("30 days");
/** Apple refuses a provider token older than an hour and a new one more often than every 20 minutes. */
const APNS_JWT_SECONDS = 50 * 60;

export const PUSH_OFF_TOPIC = "push:off";
/** In the owner's home. The gate and the sandbox keep it from agents. */
export const KEYS_FOLDER = ".harness/keys";
const PHONES = {
  ios: { alerts: "iPhone", phone: "your iPhone", key: "the key from Apple" },
  android: { alerts: "Android", phone: "your Android phone", key: "the key from Google" },
} as const;

const APPLE_REFUSED = "Apple refused ";
const KEY_REFUSED = `${APPLE_REFUSED}the key. Check the key id, the team id and the file in Settings, Phone alerts.`;
const APP_REFUSED = `${APPLE_REFUSED}the app's bundle id. Check it in Settings, Phone alerts.`;
const REFUSALS: Readonly<Record<string, string>> = {
  BadEnvironmentKeyIdInToken: `${APPLE_REFUSED}the key: it is for the other environment. An app installed from Xcode needs a Sandbox key, one from TestFlight a Production key.`,
  InvalidProviderToken: KEY_REFUSED,
  DeviceTokenNotForTopic: APP_REFUSED,
  BadTopic: APP_REFUSED,
  TopicDisallowed: APP_REFUSED,
};
const refusalText = (reason: string) =>
  REFUSALS[reason] ?? `${APPLE_REFUSED}the alert (${reason.slice(0, 80)}).`;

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

export interface Delivery {
  /** The tokens of the devices that did not get it, to try again; null when it is all of them. */
  readonly again: ReadonlyArray<string> | null;
  /** Whether at least one device has it. */
  readonly reached: boolean;
}

export class HarnessPush extends Context.Service<
  HarnessPush,
  {
    /**
     * Whether alerts reach it now: false while its platform has no key on this host. It lasts as
     * long as that session, which has one phone: what it registered before is replaced.
     */
    readonly register: (
      device: HarnessPushDevice,
      sessionId: string,
      leaveKey?: string,
    ) => Effect.Effect<boolean, HarnessStateError>;
    readonly unregister: (token: string) => Effect.Effect<void, HarnessStateError>;
    /** Ends the registration that was made with this key, if there is one. */
    readonly leave: (leaveKey: string) => Effect.Effect<void, HarnessStateError>;
    /** Sends once to each device, or only to the tokens in `to`. */
    readonly send: (alert: PushAlert, to?: ReadonlyArray<string>) => Effect.Effect<Delivery>;
    /** Whether a registered device's platform has a key. */
    readonly ready: Effect.Effect<boolean>;
  }
>()("t3/harness/push/HarnessPush") {}

export interface PushSources {
  /** Read for every alert, so a key added in settings takes effect without a restart. */
  readonly config: Effect.Effect<PushConfig>;
  readonly environmentId: Effect.Effect<string>;
  /** When a phone's session was last connected, in epoch milliseconds; null once it is over. */
  readonly session: (
    sessionId: string,
  ) => Effect.Effect<{ readonly lastSeen: number | null } | null, HarnessStateError>;
}

const make = Effect.fn("HarnessPush.make")(function* (input: PushSources) {
  const transport = yield* PushTransport;
  const notices = yield* OwnerNotices;
  const store = yield* jsonState("harness-push-devices.json", StateSchema, {
    devices: [],
  } as State);
  const apnsToken = yield* Ref.make<{ key: string; jwt: string; at: number } | null>(null);
  const fcmToken = yield* Ref.make<{ key: string; token: string; until: number } | null>(null);
  const lock = yield* Semaphore.make(1);
  const nowSeconds = Effect.map(Clock.currentTimeMillis, (millis) => Math.floor(millis / 1000));

  const remove = (isGone: (entry: Registration) => boolean) =>
    store.update((state) =>
      Effect.succeed([
        undefined,
        state.devices.some(isGone)
          ? { ...state, devices: state.devices.filter((entry) => !isGone(entry)) }
          : state,
      ] as const),
    );
  const removeToken = (token: string) => remove(({ device }) => device.token === token);

  const jwtFor = Effect.fn("HarnessPush.apnsJwt")(function* (config: ApnsConfig) {
    const now = yield* nowSeconds;
    const key = `${config.teamId}:${config.keyId}:${config.key}`;
    const cached = yield* Ref.get(apnsToken);
    if (cached !== null && cached.key === key && now - cached.at < APNS_JWT_SECONDS) {
      return cached.jwt;
    }
    const jwt = yield* Effect.try({
      try: () => apnsJwt(config, now),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (jwt !== null) yield* Ref.set(apnsToken, { key, jwt, at: now });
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

  const sendToApple = Effect.fn("HarnessPush.sendToApple")(function* (
    device: Extract<HarnessPushDevice, { readonly platform: "ios" }>,
    alert: PushAlert,
    config: ApnsConfig,
    environmentId: string,
  ) {
    const jwt = yield* jwtFor(config);
    // The file holds no key Apple could ever take.
    if (jwt === null) return { outcome: "refused", reason: "InvalidProviderToken" } as const;
    const response = yield* transport.send(
      apnsRequest({ config, jwt, device, alert, environmentId }),
    );
    const reason = apnsReason(response);
    // Any other refusal keeps the token, since Apple wants no new one for 20 minutes.
    if (refusesToken(reason)) yield* Ref.set(apnsToken, null);
    return { outcome: apnsOutcome(response), reason };
  });

  const sendToGoogle = Effect.fn("HarnessPush.sendToGoogle")(function* (
    token: string,
    alert: PushAlert,
    account: FcmServiceAccount,
    environmentId: string,
  ) {
    const accessToken = yield* accessTokenFor(account);
    const response = yield* transport.send(
      fcmRequest({ account, accessToken, token, alert, environmentId }),
    );
    const outcome = fcmOutcome(response);
    if (outcome === "reauth") yield* Ref.set(fcmToken, null);
    return { outcome, reason: String(response.status) };
  });

  /** One device's answer; null while its platform has no key. */
  const sendTo = Effect.fn("HarnessPush.sendTo")(function* (
    device: HarnessPushDevice,
    alert: PushAlert,
    config: PushConfig,
    environmentId: string,
  ) {
    const sending =
      device.platform === "ios"
        ? config.apns && sendToApple(device, alert, config.apns, environmentId)
        : config.fcm && sendToGoogle(device.token, alert, config.fcm, environmentId);
    if (sending === null) return null;
    const answer: { readonly outcome: SendOutcome; readonly reason: string } = yield* sending;
    if (answer.outcome === "drop") {
      yield* removeToken(device.token);
      yield* Effect.logInfo("Resolver push: dropped a device whose token is gone", {
        platform: device.platform,
      });
    } else if (answer.outcome !== "sent") {
      yield* Effect.logWarning("Resolver push not delivered", {
        platform: device.platform,
        ...answer,
      });
    }
    return answer;
  });

  const shownNotice = Effect.map(notices.list(), (all) =>
    all.find((notice) => notice.id === PUSH_OFF_TOPIC),
  );
  const setTold = (told: string | undefined) =>
    store.update(({ devices }) =>
      Effect.succeed([undefined, told === undefined ? { devices } : { devices, told }] as const),
    );
  /** The last reason the owner heard of, whether or not its notice was dismissed. */
  const lastTold = Effect.gen(function* () {
    return (yield* store.read).told ?? (yield* shownNotice)?.body;
  });
  const takeBack = Effect.andThen(notices.withdraw(PUSH_OFF_TOPIC), setTold(undefined));

  /** Tells the owner why alerts do not go out, once for each reason: phones register again and again. */
  const tell = Effect.fn("HarnessPush.tell")(function* (body: string) {
    if ((yield* lastTold) === body) return;
    yield* setTold(body);
    yield* notices.put({
      topic: PUSH_OFF_TOPIC,
      title: "Phone alerts are off",
      body,
      threadId: null,
    });
  });

  /**
   * The notice while a registered phone's platform has no key on this host. One about a refused
   * key stays until Apple takes an alert, or no phone is left.
   */
  const hint = Effect.fn("HarnessPush.hint")(
    function* (devices: ReadonlyArray<HarnessPushDevice>, config: PushConfig) {
      const missing = (["ios", "android"] as const).filter((platform) =>
        devices.some((device) => device.platform === platform && !hasKey(config, device)),
      );
      const misplaced = missing.find((platform) => config.misplaced?.includes(platform));
      if (misplaced !== undefined) {
        return yield* tell(
          `The key for ${PHONES[misplaced].alerts} alerts is not used: its file is not in ~/${KEYS_FOLDER}. Move it into that folder, then set its new path in Settings, Phone alerts.`,
        );
      }
      if (missing.length > 0) {
        const phones = missing.map((platform) => PHONES[platform]);
        const [what, add] =
          phones.length === 1
            ? [`${phones[0]!.key} is missing`, "Add it"]
            : ["their keys are missing", "Add them"];
        return yield* tell(
          `This computer can't send alerts to ${phones.map(({ phone }) => phone).join(" and ")} yet: ${what}. ${add} there in Settings, Phone alerts.`,
        );
      }
      const told = yield* lastTold;
      if (told === undefined) return;
      if (devices.length > 0 && told.startsWith(APPLE_REFUSED)) return;
      yield* takeBack;
    },
    Effect.catch((error) => Effect.logWarning("Resolver push hint not updated", { error })),
  );

  const stands = Effect.fnUntraced(function* ({ registeredAt, sessionId }: Registration) {
    const session = sessionId === undefined ? null : yield* input.session(sessionId);
    if (session === null) return false;
    const lastSign = Math.max(Date.parse(registeredAt), session.lastSeen ?? 0);
    return (yield* Clock.currentTimeMillis) - lastSign < SILENT;
  });
  /** The phones that still have a right to alerts. The others are forgotten here. */
  const devicesNow = store
    .update((state) =>
      Effect.map(
        Effect.filter(state.devices, stands),
        (devices) =>
          [
            devices.map(({ device }) => device),
            devices.length === state.devices.length ? state : { ...state, devices },
          ] as const,
      ),
    )
    .pipe(Effect.withSpan("HarnessPush.devices"));

  /** What Apple said to this alert, for the owner: its refusal, or that it takes them again. */
  const settle = Effect.fn("HarnessPush.settle")(
    function* (refusal: string | undefined, taken: boolean) {
      if (refusal !== undefined) return yield* tell(refusalText(refusal));
      if (taken && (yield* lastTold)?.startsWith(APPLE_REFUSED)) yield* takeBack;
    },
    Effect.catch((error) => Effect.logWarning("Resolver push notice not updated", { error })),
  );

  const send = Effect.fn("HarnessPush.send")(
    function* (alert: PushAlert, to?: ReadonlyArray<string>) {
      const devices = (yield* devicesNow).filter((device) => to?.includes(device.token) ?? true);
      const config = yield* input.config;
      const environmentId = yield* input.environmentId;
      const again: Array<string> = [];
      let reached = false;
      let refusal: string | undefined;
      let taken = false;
      for (const device of devices) {
        const answer = yield* sendTo(device, alert, config, environmentId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Resolver push send failed", {
              platform: device.platform,
              cause,
            }).pipe(Effect.as({ outcome: "failed", reason: "" } as const)),
          ),
        );
        if (answer === null || answer.outcome === "drop") continue;
        if (answer.outcome === "sent") {
          reached = true;
          taken ||= device.platform === "ios";
        } else {
          again.push(device.token);
        }
        if (answer.outcome === "refused") refusal ??= answer.reason;
      }
      yield* settle(refusal, taken);
      return { again, reached };
    },
    (effect, _alert, to) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Resolver push alert failed", { cause }).pipe(
            Effect.as({ again: to ?? null, reached: false }),
          ),
        ),
        // One alert at a time gets a provider token once for all that follow; Apple refuses one
        // that changes more often than every 20 minutes.
        lock.withPermits(1),
      ),
  );

  return HarnessPush.of({
    register: Effect.fn("HarnessPush.register")(function* (device, sessionId, leaveKey) {
      const registeredAt = DateTime.formatIso(yield* DateTime.now);
      yield* store.update((state) =>
        Effect.succeed([
          undefined,
          {
            ...state,
            devices: [
              ...state.devices.filter(
                (entry) => entry.device.token !== device.token && entry.sessionId !== sessionId,
              ),
              {
                device,
                registeredAt,
                sessionId,
                ...(leaveKey === undefined ? {} : { leaveHash: hashOf(leaveKey) }),
              },
            ].slice(-MAX_DEVICES),
          },
        ] as const),
      );
      const config = yield* input.config;
      yield* hint(yield* devicesNow, config);
      return hasKey(config, device);
    }),
    unregister: Effect.fn("HarnessPush.unregister")(function* (token) {
      yield* removeToken(token);
      yield* hint(yield* devicesNow, yield* input.config);
    }),
    leave: Effect.fn("HarnessPush.leave")(function* (leaveKey) {
      const hash = hashOf(leaveKey);
      yield* remove(({ leaveHash }) => leaveHash === hash);
      yield* hint(yield* devicesNow, yield* input.config);
    }),
    send,
    ready: Effect.gen(function* () {
      const devices = yield* devicesNow;
      const config = yield* input.config;
      yield* hint(devices, config);
      return devices.some((device) => hasKey(config, device));
    }).pipe(
      Effect.catch((error) =>
        // An alert that is not tried counts as told; one that is tried and fails does not.
        Effect.logWarning("Resolver push devices unreadable", { error }).pipe(Effect.as(true)),
      ),
      Effect.withSpan("HarnessPush.ready"),
    ),
  });
});

export const layer = (input: PushSources) => Layer.effect(HarnessPush, make(input));
