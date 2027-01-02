// oxlint-disable effecttsgo/node-builtin-import -- ES256 and RS256 signing of the APNs and FCM tokens needs node:crypto's key handling.
import * as NodeCrypto from "node:crypto";

import type { HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// APNs (HTTP/2, token auth) and FCM (HTTP v1) requests for one alert. An alert passes through Apple
// or Google and shows on the lock screen: a ticket code and a fixed sentence, never an agent's words.

export interface PushAlert {
  readonly title: string;
  readonly body: string;
  readonly threadId: string;
  /** The ticket whose test a tap opens. */
  readonly test?: string;
}

/** What a tap needs: the mobile app opens the ticket's test, else `/threads/<environmentId>/<threadId>`. */
const tapData = ({ threadId, test }: PushAlert, environmentId: string) => ({
  environmentId,
  threadId,
  ...(test === undefined ? {} : { test }),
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
    // A chat's next alert replaces its last one on the phone. Apple takes 64 bytes at most.
    "apns-collapse-id": input.alert.threadId.slice(-64),
    "content-type": "application/json",
  },
  // expo-notifications reads a remote notification's data from `body`.
  body: JSON.stringify({
    aps: { alert: { title: input.alert.title, body: input.alert.body }, sound: "default" },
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
      notification: { title: input.alert.title, body: input.alert.body },
      // FCM data values are strings; expo-notifications hands them to the app as they are.
      data: tapData(input.alert, input.environmentId),
      // The channel the mobile app creates when it asks for permission.
      android: { priority: "high", notification: { channel_id: "agent-alerts" } },
    },
  }),
  http2: false,
});

/**
 * What a send's answer means: `drop` when the device's token is dead (uninstalled, expired),
 * `reauth` when the provider token is too old, `refused` when the key or the app is wrong, which
 * only the owner can change, else `sent` or `failed`.
 */
export type SendOutcome = "sent" | "drop" | "reauth" | "refused" | "failed";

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

/** Apple's word for why it did not take an alert, else the status it answered with. */
export const apnsReason = (response: PushResponse): string =>
  reasonOf(response.body) || String(response.status);

/** Apple refused the signed provider token itself. Every other refusal is about something else. */
export const refusesToken = (reason: string): boolean =>
  reason === "ExpiredProviderToken" || reason === "InvalidProviderToken";

const APNS_DEAD = new Set(["BadDeviceToken", "Unregistered", "ExpiredToken"]);

export const apnsOutcome = (response: PushResponse): SendOutcome => {
  if (response.status === 200) return "sent";
  const reason = apnsReason(response);
  if (response.status === 410 || APNS_DEAD.has(reason)) return "drop";
  if (reason === "ExpiredProviderToken") return "reauth";
  return response.status === 400 || response.status === 403 ? "refused" : "failed";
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
