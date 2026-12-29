// oxlint-disable effecttsgo/node-builtin-import -- test keys are generated per run with node:crypto; no key is committed.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { HARNESS_PUSH_WS_METHODS, type HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import { WAITS_FOR_PROVIDER_CODE } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { requiredScopeForRpcMethod } from "../../auth/RpcAuthorization.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import { OwnerNotices, layer as ownerNoticesLayer } from "../waiting/OwnerNotices.ts";
import { alertFor } from "./events.ts";
import { HarnessPush, PUSH_OFF_TOPIC, type PushConfig, layer as pushLayer } from "./HarnessPush.ts";
import { type PushRequest, type PushResponse, PushTransport, pushAlert } from "./senders.ts";

const ec = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const rsa = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });

const apns = {
  keyId: "KEY1234567",
  teamId: "TEAM123456",
  bundleId: "com.invoyer.harness",
  key: ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const fcm = {
  projectId: "harness-test",
  clientEmail: "push@harness-test.iam.gserviceaccount.com",
  privateKey: rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

const iphone: HarnessPushDevice = {
  platform: "ios",
  token: "a1b2c3",
  apnsEnvironment: "production",
};
const devPhone: HarnessPushDevice = {
  platform: "ios",
  token: "d4e5f6",
  apnsEnvironment: "development",
};
const pixel: HarnessPushDevice = { platform: "android", token: "fcm-token-1" };

const alert = pushAlert("waiting", {
  title: "INVR-595 · Resolver on T3 coordinator",
  ticket: "INVR-595",
  threadId: "thread-1",
});

/** Answers by URL: APNs per device token, Google's token exchange, FCM sends. */
const fakeTransport = (answers: { readonly apns?: number; readonly fcm?: number } = {}) => {
  const sent: Array<PushRequest> = [];
  const transport = PushTransport.of({
    send: (request) =>
      Effect.sync((): PushResponse => {
        sent.push(request);
        if (request.url === "https://oauth2.googleapis.com/token") {
          return {
            status: 200,
            body: JSON.stringify({ access_token: "ya29.test", expires_in: 3600 }),
          };
        }
        if (request.url.startsWith("https://fcm.googleapis.com/")) {
          const status = answers.fcm ?? 200;
          return {
            status,
            body:
              status === 404
                ? JSON.stringify({ error: { message: "Requested entity was not found." } })
                : "{}",
          };
        }
        const status = answers.apns ?? 200;
        return { status, body: status === 410 ? JSON.stringify({ reason: "Unregistered" }) : "" };
      }),
  });
  return { sent, transport };
};

const setup = (config: { current: PushConfig }, answers?: Parameters<typeof fakeTransport>[0]) => {
  const fake = fakeTransport(answers);
  const layer = pushLayer({
    config: Effect.sync(() => config.current),
    environmentId: Effect.succeed("env-1"),
  }).pipe(
    Layer.provide(Layer.succeed(PushTransport, fake.transport)),
    Layer.provideMerge(ownerNoticesLayer),
    Layer.provideMerge(baseLayer("harness-push-test-")),
  );
  return { ...fake, layer };
};

const sendAlert = Effect.gen(function* () {
  const push = yield* HarnessPush;
  yield* push.alert(alert);
  yield* push.drain;
});

const decodeJwt = (jwt: string) => {
  const [header, claims, signature] = jwt.split(".");
  return {
    header: JSON.parse(Buffer.from(header!, "base64url").toString()),
    claims: JSON.parse(Buffer.from(claims!, "base64url").toString()),
    signed: `${header}.${claims}`,
    signature: Buffer.from(signature!, "base64url"),
  };
};

describe("HarnessPush", () => {
  it.effect("sends APNs over HTTP/2 with an ES256 provider token and a tap target", () => {
    const { sent, layer } = setup({ current: { apns, fcm: null } });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      assert.isTrue(yield* push.register(iphone));
      yield* push.register(devPhone);
      yield* sendAlert;

      assert.deepStrictEqual(
        sent.map((request) => request.url),
        [
          "https://api.push.apple.com/3/device/a1b2c3",
          "https://api.sandbox.push.apple.com/3/device/d4e5f6",
        ],
      );
      const request = sent[0]!;
      assert.isTrue(request.http2);
      assert.strictEqual(request.headers["apns-topic"], "com.invoyer.harness");
      assert.strictEqual(request.headers["apns-push-type"], "alert");
      const jwt = decodeJwt(request.headers.authorization!.replace(/^bearer /u, ""));
      assert.deepStrictEqual(jwt.header, { alg: "ES256", kid: "KEY1234567" });
      assert.strictEqual(jwt.claims.iss, "TEAM123456");
      assert.isTrue(
        NodeCrypto.verify(
          "sha256",
          Buffer.from(jwt.signed),
          { key: ec.publicKey, dsaEncoding: "ieee-p1363" },
          jwt.signature,
        ),
      );
      assert.deepStrictEqual(JSON.parse(request.body), {
        aps: {
          alert: { title: "INVR-595 · Resolver on T3 coordinator", body: "Waiting on you" },
          sound: "default",
        },
        body: { kind: "waiting", environmentId: "env-1", threadId: "thread-1", ticket: "INVR-595" },
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("exchanges the FCM service account for a token once, then sends HTTP v1", () => {
    const { sent, layer } = setup({ current: { apns: null, fcm } });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* push.register(pixel);
      yield* sendAlert;
      yield* sendAlert;

      assert.deepStrictEqual(
        sent.map((request) => request.url),
        [
          "https://oauth2.googleapis.com/token",
          "https://fcm.googleapis.com/v1/projects/harness-test/messages:send",
          "https://fcm.googleapis.com/v1/projects/harness-test/messages:send",
        ],
      );
      const assertion = new URLSearchParams(sent[0]!.body).get("assertion")!;
      const jwt = decodeJwt(assertion);
      assert.strictEqual(jwt.header.alg, "RS256");
      assert.strictEqual(jwt.claims.iss, fcm.clientEmail);
      assert.strictEqual(jwt.claims.scope, "https://www.googleapis.com/auth/firebase.messaging");
      assert.isTrue(
        NodeCrypto.verify("sha256", Buffer.from(jwt.signed), rsa.publicKey, jwt.signature),
      );
      const send = sent[1]!;
      assert.isFalse(send.http2);
      assert.strictEqual(send.headers.authorization, "Bearer ya29.test");
      assert.deepStrictEqual(JSON.parse(send.body), {
        message: {
          token: "fcm-token-1",
          notification: { title: "INVR-595 · Resolver on T3 coordinator", body: "Waiting on you" },
          data: {
            kind: "waiting",
            environmentId: "env-1",
            threadId: "thread-1",
            ticket: "INVR-595",
          },
          android: { priority: "high", notification: { channel_id: "agent-alerts" } },
        },
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends one alert once to each device, and drops a device whose token is dead", () => {
    const { sent, layer } = setup({ current: { apns, fcm } }, { apns: 410, fcm: 404 });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* push.register(iphone);
      yield* push.register(pixel);
      yield* push.register(iphone);
      yield* sendAlert;
      const deliveries = sent.filter((request) => !request.url.includes("oauth2"));
      assert.deepStrictEqual(deliveries.map((request) => request.url).toSorted(), [
        "https://api.push.apple.com/3/device/a1b2c3",
        "https://fcm.googleapis.com/v1/projects/harness-test/messages:send",
      ]);

      // Both tokens answered dead: the next alert has no device to go to.
      sent.length = 0;
      yield* sendAlert;
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends nothing without keys, shows a hint, and withdraws it once keys exist", () => {
    const config: { current: PushConfig } = { current: { apns: null, fcm: null } };
    const { sent, layer } = setup(config);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      const notices = yield* OwnerNotices;
      assert.isFalse(yield* push.register(iphone));
      yield* sendAlert;
      assert.deepStrictEqual(sent, []);
      const hint = (yield* notices.list()).find((notice) => notice.id === PUSH_OFF_TOPIC);
      assert.strictEqual(hint?.title, "Phone alerts are off");

      config.current = { apns, fcm: null };
      yield* sendAlert;
      assert.strictEqual(sent.length, 1);
      assert.isFalse((yield* notices.list()).some((notice) => notice.id === PUSH_OFF_TOPIC));

      yield* push.unregister(iphone.token);
      sent.length = 0;
      yield* sendAlert;
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(layer));
  });

  it("lets only the owner's devices register or unregister a phone", () => {
    assert.strictEqual(
      requiredScopeForRpcMethod(HARNESS_PUSH_WS_METHODS.register),
      AuthAccessWriteScope,
    );
    assert.strictEqual(
      requiredScopeForRpcMethod(HARNESS_PUSH_WS_METHODS.unregister),
      AuthAccessWriteScope,
    );
  });
});

describe("alertFor", () => {
  const shell = (overrides: Record<string, unknown> = {}) =>
    ({
      id: "thread-1",
      title: "Coordinator",
      archivedAt: null,
      issues: [],
      lineage: { relationshipToParent: null },
      pendingRuntimeRequest: { id: "request-1", kind: "user_input" },
      ...overrides,
    }) as never;
  const request = (status: string) =>
    ({
      type: "runtime-request.updated",
      threadId: "thread-1",
      payload: { id: "request-1", status },
    }) as never;
  const run = (status: string, delegatedTaskId?: string) =>
    ({
      type: "run.updated",
      threadId: "thread-1",
      payload: { id: "run-1", status, ...(delegatedTaskId ? { delegatedTaskId } : {}) },
    }) as never;

  it("alerts on the owner's question and a failed run, not on what an agent answers", () => {
    assert.strictEqual(alertFor(request("pending"), shell())?.kind, "waiting");
    assert.isNull(alertFor(request("resolved"), shell()));
    assert.isNull(
      alertFor(
        request("pending"),
        shell({ pendingRuntimeRequest: { id: "request-1", kind: "auth_refresh" } }),
      ),
    );
    // A subagent's question goes to its coordinating agent, unless only the owner can answer it.
    const child = { lineage: { relationshipToParent: "subagent" } };
    assert.isNull(alertFor(request("pending"), shell(child)));
    assert.strictEqual(
      alertFor(
        request("pending"),
        shell({
          ...child,
          pendingRuntimeRequest: { id: "request-1", kind: "user_input", userOnly: true },
        }),
      )?.kind,
      "waiting",
    );
    assert.strictEqual(alertFor(run("failed"), shell())?.kind, "sessionFailed");
    // A delegated run's end alerts as its unit's end instead.
    assert.isNull(alertFor(run("failed", "node-1"), shell()));
    assert.isNull(alertFor(run("completed"), shell()));
    assert.isNull(alertFor(run("failed"), shell({ archivedAt: "2026-12-19T00:00:00Z" })));
    // Cut off from Claude, it goes on by itself; the outage has one notice of its own.
    assert.isNull(alertFor(run("failed"), shell({ lastErrorCode: WAITS_FOR_PROVIDER_CODE })));
    // Refused for a limit with nothing waiting, it ended.
    const limited = shell({ lastErrorClass: "usage_limit", lastErrorCode: "api_error" });
    assert.strictEqual(alertFor(run("failed"), limited)?.kind, "sessionFailed");
  });
});
