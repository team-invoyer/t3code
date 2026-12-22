// oxlint-disable effecttsgo/node-builtin-import -- ES256 and RS256 signing of the APNs and FCM tokens needs node:crypto's key handling.
import * as NodeCrypto from "node:crypto";

import type { HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// APNs (HTTP/2, token auth) and FCM (HTTP v1) requests for one alert. A payload carries the
// alert's kind, ticket code, short title and where a tap opens: never a body an agent wrote.

export type PushKind = "waiting" | "unitFinished" | "sessionFailed" | "readyForTesting";

export interface PushAlert {
  readonly kind: PushKind;
  readonly title: string;
  readonly ticket: string | null;
  readonly threadId: string | null;
}

const BODIES: Record<PushKind, string> = {
  waiting: "Waiting on you",
  unitFinished: "A unit finished",
  sessionFailed: "A session failed",
  readyForTesting: "Ready for testing",
};

const TITLE_LIMIT = 60;
const clip = (text: string) => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= TITLE_LIMIT ? line : `${line.slice(0, TITLE_LIMIT - 1)}…`;
};

/** The alert for an event, its title cut to one short line. */
export const pushAlert = (
  kind: PushKind,
  input: {
    readonly title: string;
    readonly ticket: string | null;
    readonly threadId: string | null;
  },
): PushAlert => ({
  kind,
  title: clip(input.title === "" ? (input.ticket ?? "Resolver") : input.title),
  ticket: input.ticket,
  threadId: input.threadId,
});

/** What a tap needs: the mobile app opens `/threads/<environmentId>/<threadId>`. */
const tapData = (alert: PushAlert, environmentId: string) => ({
  kind: alert.kind,
  environmentId,
  ...(alert.threadId === null ? {} : { threadId: alert.threadId }),
  ...(alert.ticket === null ? {} : { ticket: alert.ticket }),
});

export interface ApnsConfig {
  readonly keyId: string;
  readonly teamId: string;
  readonly bundleId: string;
  /** The .p8 file's PEM text. */
  readonly key: string;
}

export interface FcmServiceAccount {
  readonly projectId: string;
  readonly clientEmail: string;
  readonly privateKey: string;
}

export interface PushRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** APNs answers only over HTTP/2. */
  readonly http2: boolean;
}

export interface PushResponse {
  readonly status: number;
  readonly body: string;
}

export class PushTransportError extends Schema.TaggedError<PushTransportError>()(
  "PushTransportError",
  { url: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Push request to ${this.url} failed: ${this.detail}`;
  }
}

/** The network under the senders; tests swap in a fake. */
export class PushTransport extends Context.Service<
  PushTransport,
  { readonly send: (request: PushRequest) => Effect.Effect<PushResponse, PushTransportError> }
>()("t3/harness/push/senders/PushTransport") {}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

const signedJwt = (
  header: Record<string, string>,
  claims: Record<string, string | number>,
  sign: (data: string) => Buffer,
) => {
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  return `${unsigned}.${base64url(sign(unsigned))}`;
};

/** The APNs provider token (ES256). Apple takes one at most every 20 minutes, under an hour old. */
export const apnsJwt = (config: ApnsConfig, nowSeconds: number) =>
  signedJwt({ alg: "ES256", kid: config.keyId }, { iss: config.teamId, iat: nowSeconds }, (data) =>
    NodeCrypto.sign("sha256", Buffer.from(data), { key: config.key, dsaEncoding: "ieee-p1363" }),
  );

export const apnsRequest = (input: {
  readonly config: ApnsConfig;
  readonly jwt: string;
  readonly device: Extract<HarnessPushDevice, { readonly platform: "ios" }>;
  readonly alert: PushAlert;
  readonly environmentId: string;
}): PushRequest => ({
  url: `https://${input.device.apnsEnvironment === "development" ? "api.sandbox.push.apple.com" : "api.push.apple.com"}/3/device/${encodeURIComponent(input.device.token)}`,
  headers: {
    authorization: `bearer ${input.jwt}`,
    "apns-topic": input.config.bundleId,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "content-type": "application/json",
  },
  // expo-notifications reads a remote notification's data from `body`.
  body: JSON.stringify({
    aps: { alert: { title: input.alert.title, body: BODIES[input.alert.kind] }, sound: "default" },
    body: tapData(input.alert, input.environmentId),
  }),
  http2: true,
});

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** The service account's OAuth exchange (RS256 assertion) for an FCM access token. */
export const fcmTokenRequest = (account: FcmServiceAccount, nowSeconds: number): PushRequest => {
  const assertion = signedJwt(
    { alg: "RS256", typ: "JWT" },
    {
      iss: account.clientEmail,
      scope: FCM_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    },
    (data) => NodeCrypto.sign("sha256", Buffer.from(data), account.privateKey),
  );
  return {
    url: GOOGLE_TOKEN_URL,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
    http2: false,
  };
};

export const fcmRequest = (input: {
  readonly account: FcmServiceAccount;
  readonly accessToken: string;
  readonly token: string;
  readonly alert: PushAlert;
  readonly environmentId: string;
}): PushRequest => ({
  url: `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(input.account.projectId)}/messages:send`,
  headers: {
    authorization: `Bearer ${input.accessToken}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({
    message: {
      token: input.token,
      notification: { title: input.alert.title, body: BODIES[input.alert.kind] },
      // FCM data values are strings; expo-notifications hands them to the app as they are.
      data: tapData(input.alert, input.environmentId),
      // The channel the mobile app creates when it asks for permission.
      android: { priority: "high", notification: { channel_id: "agent-alerts" } },
    },
  }),
  http2: false,
});

/**
 * What a send's answer means for the device: `drop` when the token is dead (uninstalled,
 * expired, wrong app), `reauth` when the provider token was refused, else `sent` or `failed`.
 */
export type SendOutcome = "sent" | "drop" | "reauth" | "failed";

const reasonOf = (body: string): string => {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return "";
    const record = parsed as { reason?: unknown; error?: { message?: unknown } };
    if (typeof record.reason === "string") return record.reason;
    return typeof record.error?.message === "string" ? record.error.message : "";
  } catch {
    return "";
  }
};

const APNS_DEAD = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
  "ExpiredToken",
]);

export const apnsOutcome = (response: PushResponse): SendOutcome => {
  if (response.status === 200) return "sent";
  if (response.status === 410) return "drop";
  const reason = reasonOf(response.body);
  if (APNS_DEAD.has(reason)) return "drop";
  if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") return "reauth";
  return "failed";
};

export const fcmOutcome = (response: PushResponse): SendOutcome => {
  if (response.status === 200) return "sent";
  if (response.status === 404) return "drop";
  if (response.status === 400 && /registration token/iu.test(reasonOf(response.body))) {
    return "drop";
  }
  if (response.status === 401) return "reauth";
  return "failed";
};
