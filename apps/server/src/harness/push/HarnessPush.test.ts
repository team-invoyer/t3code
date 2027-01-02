// oxlint-disable effecttsgo/node-builtin-import -- test keys are generated per run with node:crypto; no key is committed.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { HARNESS_PUSH_WS_METHODS, type HarnessPushDevice } from "@t3tools/contracts/harnessPush";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { requiredScopeForRpcMethod } from "../../auth/RpcAuthorization.ts";
import { HarnessStateError } from "../units/jsonState.ts";
import { OwnerNotices, layer as ownerNoticesLayer } from "../waiting/OwnerNotices.ts";
import { loadPushConfig } from "./config.ts";
import { HarnessPush, PUSH_OFF_TOPIC, type PushConfig, layer as pushLayer } from "./HarnessPush.ts";
import { memoryState } from "./memoryState.testkit.ts";
import {
  type PushAlert,
  type PushRequest,
  type PushResponse,
  PushTransport,
  PushTransportError,
} from "./senders.ts";

const newKey = () => NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = (pair: ReturnType<typeof newKey>) =>
  pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ec = newKey();
const rsa = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });

const apns = {
  keyId: "KEY1234567",
  teamId: "TEAM123456",
  bundleId: "com.invoyer.harness",
  key: pem(ec),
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

const alert: PushAlert = {
  title: "JKLM-595",
  body: "Has a question for you",
  threadId: "thread-1",
};

type Answer = number | readonly [status: number, reason: string] | "offline";
interface Answers {
  /** What Apple answers, for every device or by its token. */
  apns?: Answer | Readonly<Record<string, Answer>>;
  fcm?: number;
}

/** Answers by URL: APNs per device token, Google's token exchange, FCM sends. */
const fakeTransport = (answers: Answers) => {
  const sent: Array<PushRequest> = [];
  const transport = PushTransport.of({
    send: Effect.fn("PushTransport.send")(function* (request) {
      sent.push(request);
      // As over a network: another alert gets its turn before the answer comes.
      yield* Effect.yieldNow;
      if (request.url === "https://oauth2.googleapis.com/token") {
        return {
          status: 200,
          body: JSON.stringify({ access_token: "ya29.test", expires_in: 3600 }),
        } satisfies PushResponse;
      }
      if (request.url.startsWith("https://fcm.googleapis.com/")) {
        const status = answers.fcm ?? 200;
        const body = { error: { message: "Requested entity was not found." } };
        return { status, body: status === 404 ? JSON.stringify(body) : "{}" };
      }
      const { apns = 200 } = answers;
      const answer =
        typeof apns === "object" && !Array.isArray(apns)
          ? ((apns as Readonly<Record<string, Answer>>)[tokenOf(request)] ?? 200)
          : (apns as Answer);
      if (answer === "offline") {
        return yield* new PushTransportError({ url: "https://api.push.apple.com", detail: "off" });
      }
      const [status, reason] = typeof answer === "number" ? [answer, null] : answer;
      return { status, body: reason === null ? "" : JSON.stringify({ reason }) };
    }),
  });
  return { sent, transport };
};

const tokenOf = (request: PushRequest) => request.url.split("/").at(-1)!;

const setup = (
  config: { current: PushConfig },
  answers: Answers = {},
  files = new Map<string, string>(),
  /** The sessions that ended, and when the others were last connected. */
  sessions: { ended?: ReadonlyArray<string>; seen?: number; unread?: boolean } = {},
) => {
  const fake = fakeTransport(answers);
  const layer = pushLayer({
    config: Effect.sync(() => config.current),
    environmentId: Effect.succeed("env-1"),
    session: (id) =>
      Effect.suspend(() =>
        sessions.unread === true
          ? Effect.fail(
              new HarnessStateError({ file: "auth_sessions", operation: "read", detail: "locked" }),
            )
          : Effect.succeed(
              sessions.ended?.includes(id) === true ? null : { lastSeen: sessions.seen ?? null },
            ),
      ),
  }).pipe(
    Layer.provide(Layer.succeed(PushTransport, fake.transport)),
    Layer.provideMerge(ownerNoticesLayer),
    Layer.provideMerge(memoryState(files)),
  );
  return { ...fake, layer };
};

/** Each phone has a session of its own. */
const register = (
  push: HarnessPush["Service"],
  device: HarnessPushDevice,
  session = device.token,
) => push.register(device, session);

const NOT_REACHED = { again: ["a1b2c3"], reached: false };

const offNotice = Effect.gen(function* () {
  const notices = yield* OwnerNotices;
  return (yield* notices.list()).find((notice) => notice.id === PUSH_OFF_TOPIC);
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
      assert.isTrue(yield* register(push, iphone));
      yield* register(push, devPhone);
      assert.deepStrictEqual(yield* push.send(alert), { again: [], reached: true });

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
        aps: { alert: { title: "JKLM-595", body: "Has a question for you" }, sound: "default" },
        body: { environmentId: "env-1", threadId: "thread-1" },
      });
      // A second alert of the same chat takes the first one's place; Apple allows 64 bytes.
      assert.strictEqual(request.headers["apns-collapse-id"], "thread-1");
      const long = `thread:${"0123456789".repeat(8)}`;
      yield* push.send({ ...alert, threadId: long });
      assert.strictEqual(sent.at(-1)!.headers["apns-collapse-id"], long.slice(-64));
    }).pipe(Effect.provide(layer));
  });

  it.effect("exchanges the FCM service account for a token once, then sends HTTP v1", () => {
    const { sent, layer } = setup({ current: { apns: null, fcm } });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, pixel);
      yield* Effect.all([push.send(alert), push.send(alert)], { concurrency: "unbounded" });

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
          notification: { title: "JKLM-595", body: "Has a question for you" },
          data: { environmentId: "env-1", threadId: "thread-1" },
          android: { priority: "high", notification: { channel_id: "agent-alerts" } },
        },
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("adds the ticket to the tap of an alert about a test, and nothing to any other", () => {
    const { sent, layer } = setup({ current: { apns, fcm } });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      yield* register(push, pixel);
      const bodies = Effect.fnUntraced(function* (over: Partial<PushAlert>) {
        sent.length = 0;
        yield* push.send({ ...alert, ...over });
        return sent.filter(({ url }) => !url.includes("oauth2")).map(({ body }) => body);
      });
      const plain = [
        '{"aps":{"alert":{"title":"JKLM-595","body":"Has a question for you"},"sound":"default"},"body":{"environmentId":"env-1","threadId":"thread-1"}}',
        '{"message":{"token":"fcm-token-1","notification":{"title":"JKLM-595","body":"Has a question for you"},"data":{"environmentId":"env-1","threadId":"thread-1"},"android":{"priority":"high","notification":{"channel_id":"agent-alerts"}}}}',
      ];
      assert.deepStrictEqual(yield* bodies({}), plain);
      const tap = '"threadId":"thread-1"';
      assert.deepStrictEqual(
        yield* bodies({ test: "JKLM-595" }),
        plain.map((body) => body.replace(tap, `${tap},"test":"JKLM-595"`)),
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends one alert once to each device, and drops a device whose token is dead", () => {
    const { sent, layer } = setup({ current: { apns, fcm } }, { apns: 410, fcm: 404 });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      yield* register(push, pixel);
      yield* register(push, iphone);
      assert.deepStrictEqual(yield* push.send(alert), { again: [], reached: false });
      const deliveries = sent.filter((request) => !request.url.includes("oauth2"));
      assert.deepStrictEqual(deliveries.map((request) => request.url).toSorted(), [
        "https://api.push.apple.com/3/device/a1b2c3",
        "https://fcm.googleapis.com/v1/projects/harness-test/messages:send",
      ]);

      // Both tokens answered dead: the next alert has no device to go to.
      sent.length = 0;
      assert.isFalse(yield* push.ready);
      yield* push.send(alert);
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("names the devices to try again, and tries only those", () => {
    const answers: Answers = { apns: { d4e5f6: 503 } };
    const { sent, layer } = setup({ current: { apns, fcm: null } }, answers);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      yield* register(push, devPhone);
      assert.deepStrictEqual(yield* push.send(alert), { again: ["d4e5f6"], reached: true });
      assert.deepStrictEqual(sent.map(tokenOf), ["a1b2c3", "d4e5f6"]);

      sent.length = 0;
      for (const answer of [[429, "TooManyRequests"], "offline"] as const) {
        answers.apns = { d4e5f6: answer };
        assert.deepStrictEqual(yield* push.send(alert, ["d4e5f6"]), {
          again: ["d4e5f6"],
          reached: false,
        });
      }
      answers.apns = 200;
      assert.deepStrictEqual(yield* push.send(alert, ["d4e5f6"]), { again: [], reached: true });
      assert.deepStrictEqual(sent.map(tokenOf), ["d4e5f6", "d4e5f6", "d4e5f6"]);
      // A busy or unreachable Apple says nothing about the key.
      assert.isUndefined(yield* offNotice);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["ExpiredProviderToken", true],
    ["InvalidProviderToken", true],
    // Nothing is wrong with the token, and Apple takes no new one for 20 minutes.
    ["BadEnvironmentKeyIdInToken", false],
    ["Forbidden", false],
    [null, false],
  ] as const)("after a 403 for %s the token is signed anew: %s", ([reason, anew]) => {
    const answers: Answers = { apns: reason === null ? 403 : [403, reason] };
    const { sent, layer } = setup({ current: { apns, fcm: null } }, answers);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      assert.deepStrictEqual(yield* push.send(alert), NOT_REACHED);
      // Only an outdated token says nothing about the key.
      assert.strictEqual((yield* offNotice) === undefined, reason === "ExpiredProviderToken");
      answers.apns = 200;
      assert.deepStrictEqual(yield* push.send(alert, ["a1b2c3"]), { again: [], reached: true });
      const [first, second] = sent.map((request) => request.headers.authorization);
      assert.strictEqual(first !== second, anew);
    }).pipe(Effect.provide(layer));
  });

  it.effect("an alert that never got as far as a phone is still due to all of them", () => {
    const files = new Map<string, string>();
    const config: { current: PushConfig } = { current: { apns, fcm: null } };
    const { sent, layer } = setup(config, {}, files);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      yield* register(push, devPhone);
      const [state] = files.keys();
      const devices = files.get(state!)!;
      files.set(state!, "{ half a file");
      // Not read is not "no phone": that would count as told.
      assert.isTrue(yield* push.ready);
      assert.deepStrictEqual(yield* push.send(alert), { again: null, reached: false });
      // The ones it was for are known here.
      assert.deepStrictEqual(yield* push.send(alert, ["d4e5f6"]), {
        again: ["d4e5f6"],
        reached: false,
      });
      assert.deepStrictEqual(sent, []);
      files.set(state!, devices);
      assert.deepStrictEqual(yield* push.send(alert), { again: [], reached: true });
    }).pipe(Effect.provide(layer));
  });

  it.effect("drops a token Apple calls bad", () => {
    const { layer } = setup({ current: { apns, fcm: null } }, { apns: [400, "BadDeviceToken"] });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      assert.isTrue(yield* push.ready);
      assert.deepStrictEqual(yield* push.send(alert), { again: [], reached: false });
      assert.isFalse(yield* push.ready);
      assert.isUndefined(yield* offNotice);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    [
      403,
      "BadEnvironmentKeyIdInToken",
      "Apple refused the key: it is for the other environment. An app installed from Xcode needs a Sandbox key, one from TestFlight a Production key.",
    ],
    [
      403,
      "InvalidProviderToken",
      "Apple refused the key. Check the key id, the team id and the file in Settings, Phone alerts.",
    ],
    ...["DeviceTokenNotForTopic", "BadTopic", "TopicDisallowed"].map(
      (reason) =>
        [
          400,
          reason,
          "Apple refused the app's bundle id. Check it in Settings, Phone alerts.",
        ] as const,
    ),
    [400, "BadMessageId", "Apple refused the alert (BadMessageId)."],
    [403, "x".repeat(200), `Apple refused the alert (${"x".repeat(80)}).`],
    [403, null, "Apple refused the alert (403)."],
  ] as const)("a refusal keeps the device and says why (%s %s)", ([status, reason, body]) => {
    const answers: Answers = { apns: reason === null ? status : [status, reason] };
    const config: { current: PushConfig } = { current: { apns, fcm: null } };
    const { layer } = setup(config, answers);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      assert.deepStrictEqual(yield* push.send(alert), NOT_REACHED);
      const notice = yield* offNotice;
      assert.strictEqual(notice?.title, "Phone alerts are off");
      assert.strictEqual(notice?.body, body);
      assert.isNull(notice?.threadId);

      // Told once: the next try, and a phone that registers again, leave it as it is.
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* push.send(alert, ["a1b2c3"]), NOT_REACHED);
      yield* register(push, iphone);
      assert.deepStrictEqual(yield* offNotice, notice);

      config.current = { apns: { ...apns, keyId: "KEY7654321" }, fcm: null };
      answers.apns = 200;
      assert.deepStrictEqual(yield* push.send(alert, ["a1b2c3"]), { again: [], reached: true });
      assert.isUndefined(yield* offNotice);
    }).pipe(Effect.provide(layer));
  });

  it.effect("one refused phone keeps the notice while another gets its alert", () => {
    const answers: Answers = { apns: { a1b2c3: [403, "BadEnvironmentKeyIdInToken"] } };
    const { layer } = setup({ current: { apns, fcm: null } }, answers);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      yield* register(push, devPhone);
      assert.deepStrictEqual(yield* push.send(alert), { again: ["a1b2c3"], reached: true });
      assert.include((yield* offNotice)?.body, "the other environment");
      // Without a phone there is nothing left to tell.
      yield* push.unregister("a1b2c3");
      yield* push.unregister("d4e5f6");
      assert.isUndefined(yield* offNotice);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a file that holds no key is told like a refused key, and the phone stays", () => {
    const config: { current: PushConfig } = {
      current: { apns: { ...apns, key: "not a key" }, fcm: null },
    };
    const { sent, layer } = setup(config);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      assert.deepStrictEqual(yield* push.send(alert), NOT_REACHED);
      assert.deepStrictEqual(sent, []);
      assert.include((yield* offNotice)?.body, "Check the key id, the team id and the file");
      // The right file under the same key id counts at once.
      config.current = { apns, fcm: null };
      assert.deepStrictEqual(yield* push.send(alert), { again: [], reached: true });
      assert.isUndefined(yield* offNotice);
    }).pipe(Effect.provide(layer));
  });

  it.effect("signs one Apple token for two alerts at once, also when Apple refuses the app", () => {
    const answers: Answers = {};
    const config: { current: PushConfig } = { current: { apns, fcm: null } };
    const { sent, layer } = setup(config, answers);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      yield* register(push, devPhone);
      const both = [push.send(alert), push.send({ ...alert, threadId: "thread-2" })];
      yield* Effect.all(both, { concurrency: "unbounded" });
      // Apple refuses a provider token that changes more often than every 20 minutes.
      answers.apns = [400, "DeviceTokenNotForTopic"];
      yield* Effect.all(both, { concurrency: "unbounded" });
      assert.strictEqual(sent.length, 8);
      const tokens = () => new Set(sent.map((request) => request.headers.authorization)).size;
      assert.strictEqual(tokens(), 1);
      // Another key in the same file counts at once.
      config.current = { apns: { ...apns, key: pem(newKey()) }, fcm: null };
      yield* push.send(alert);
      assert.strictEqual(tokens(), 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends nothing without keys, shows a hint, and withdraws it once keys exist", () => {
    const config: { current: PushConfig } = { current: { apns: null, fcm: null } };
    const { sent, layer } = setup(config);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      assert.isFalse(yield* push.ready);
      assert.isFalse(yield* register(push, iphone));
      assert.isFalse(yield* push.ready);
      assert.deepStrictEqual(yield* push.send(alert), { again: [], reached: false });
      assert.deepStrictEqual(sent, []);
      assert.strictEqual((yield* offNotice)?.title, "Phone alerts are off");

      config.current = { apns, fcm: null };
      assert.isTrue(yield* push.ready);
      assert.isUndefined(yield* offNotice);
      yield* push.send(alert);
      assert.strictEqual(sent.length, 1);

      // The key's file went away while no chat waited.
      config.current = { apns: null, fcm };
      assert.isFalse(yield* push.ready);
      assert.strictEqual(
        (yield* offNotice)?.body,
        "This computer can't send alerts to your iPhone yet: the key from Apple is missing. Add it there in Settings, Phone alerts.",
      );

      config.current = { apns, fcm: null };
      yield* push.unregister(iphone.token);
      sent.length = 0;
      yield* push.send(alert);
      assert.deepStrictEqual(sent, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a hint the owner dismissed stays away until its reason ends or changes", () => {
    const config: { current: PushConfig } = { current: { apns: null, fcm: null } };
    const files = new Map<string, string>();
    const start = () => setup(config, {}, files).layer;
    const dismiss = Effect.flatMap(OwnerNotices, (notices) => notices.withdraw(PUSH_OFF_TOPIC));
    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const push = yield* HarnessPush;
        yield* register(push, iphone);
        yield* dismiss;
        yield* register(push, iphone);
        assert.isFalse(yield* push.ready);
        assert.isUndefined(yield* offNotice);
      }).pipe(Effect.provide(start()));

      // The app opens again after the server was restarted.
      yield* Effect.gen(function* () {
        const push = yield* HarnessPush;
        yield* register(push, iphone);
        assert.isUndefined(yield* offNotice);

        yield* register(push, pixel);
        assert.include((yield* offNotice)?.body, "your iPhone and your Android phone");
        yield* dismiss;

        config.current = { apns, fcm };
        yield* register(push, iphone);
        config.current = { apns: null, fcm };
        yield* register(push, iphone);
        assert.include((yield* offNotice)?.body, "your iPhone yet");
      }).pipe(Effect.provide(start()));
    });
  });

  const keysAtHome = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.makeTempDirectoryScoped();
    const keys = `${home}/.harness/keys`;
    yield* fileSystem.makeDirectory(keys, { recursive: true });
    const settings = {
      apnsKeyId: apns.keyId,
      apnsTeamId: apns.teamId,
      apnsBundleId: "",
      apnsKeyPath: `${keys}/apns.p8`,
      fcmServiceAccountPath: "",
    };
    yield* fileSystem.writeFileString(settings.apnsKeyPath, apns.key);
    return { fileSystem, home, keys, settings };
  });

  it.effect("the bundle id is Resolver's own unless the owner names another", () =>
    Effect.gen(function* () {
      const { home, settings } = yield* keysAtHome;
      assert.deepStrictEqual((yield* loadPushConfig(settings, {}, home)).apns, apns);
      const env = { HARNESS_APNS_BUNDLE_ID: "com.example.app" };
      const named = yield* loadPushConfig(settings, env, home);
      assert.strictEqual(named.apns?.bundleId, "com.example.app");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("only a key in ~/.harness/keys is used", () =>
    Effect.gen(function* () {
      const { fileSystem, home, keys, settings } = yield* keysAtHome;
      const load = (apnsKeyPath: string, fcmServiceAccountPath = "") =>
        loadPushConfig({ ...settings, apnsKeyPath, fcmServiceAccountPath }, {}, home);
      const none = { apns: null, fcm: null };

      // As the owner may write it, too.
      assert.isNotNull((yield* load("~/.harness/keys/apns.p8")).apns);
      yield* fileSystem.makeDirectory(`${keys}/apple`);
      yield* fileSystem.writeFileString(`${keys}/apple/apns.p8`, apns.key);
      assert.isNotNull((yield* load(`${keys}/apple/apns.p8`)).apns);

      yield* fileSystem.makeDirectory(`${home}/.harness/keys-old`);
      for (const outside of [`${home}/apns.p8`, `${home}/.harness/keys-old/apns.p8`]) {
        yield* fileSystem.writeFileString(outside, apns.key);
        assert.deepStrictEqual(yield* load(outside), { ...none, misplaced: ["ios"] });
      }
      assert.deepStrictEqual(yield* load(`${keys}/../../apns.p8`), { ...none, misplaced: ["ios"] });
      // A link in the folder leaves the file where it is.
      yield* fileSystem.symlink(`${home}/apns.p8`, `${keys}/link.p8`);
      assert.deepStrictEqual(yield* load(`${keys}/link.p8`), { ...none, misplaced: ["ios"] });
      const account = `${home}/firebase.json`;
      yield* fileSystem.writeFileString(account, "{}");
      assert.deepStrictEqual(yield* load("", account), { ...none, misplaced: ["android"] });
      // A file that is not there is no misplaced one.
      assert.deepStrictEqual(yield* load(`${home}/gone.p8`), { ...none, misplaced: [] });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a key that lies elsewhere is told to the owner with the folder it belongs in", () => {
    const config: { current: PushConfig } = {
      current: { apns: null, fcm: null, misplaced: ["ios"] },
    };
    const { layer } = setup(config);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      assert.isFalse(yield* register(push, iphone));
      const notice = yield* offNotice;
      assert.strictEqual(notice?.title, "Phone alerts are off");
      assert.strictEqual(
        notice?.body,
        "The key for iPhone alerts is not used: its file is not in ~/.harness/keys. Move it into that folder, then set its new path in Settings, Phone alerts.",
      );
      config.current = { apns, fcm: null };
      assert.isTrue(yield* push.ready);
      assert.isUndefined(yield* offNotice);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a phone's registration ends with the session that made it", () => {
    const files = new Map<string, string>();
    const sessions = { ended: [] as ReadonlyArray<string>, unread: false };
    const { sent, layer } = setup({ current: { apns, fcm } }, {}, files, sessions);
    const reached = Effect.fnUntraced(function* (push: HarnessPush["Service"]) {
      const before = sent.length;
      yield* push.send(alert);
      return sent.slice(before).map(tokenOf);
    });
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone, "session-1");
      yield* register(push, devPhone, "session-2");
      assert.deepStrictEqual(yield* reached(push), ["a1b2c3", "d4e5f6"]);
      // The host can't tell right now: nothing goes out, and nothing is forgotten.
      sessions.unread = true;
      assert.deepStrictEqual(yield* reached(push), []);
      assert.deepStrictEqual(yield* push.send(alert), { again: null, reached: false });
      sessions.unread = false;
      sessions.ended = ["session-1"];
      assert.deepStrictEqual(yield* reached(push), ["d4e5f6"]);
      assert.notInclude([...files.values()].join(), "a1b2c3");
      // Paired again, the same phone is there once more, and only once.
      yield* register(push, iphone, "session-3");
      yield* register(push, iphone, "session-4");
      assert.deepStrictEqual(yield* reached(push), ["d4e5f6", "a1b2c3"]);
      // A new token of the same phone takes the place of the old one.
      yield* register(push, { ...iphone, token: "f0f0f0" }, "session-4");
      assert.deepStrictEqual(yield* reached(push), ["d4e5f6", "f0f0f0"]);
      sessions.ended = ["session-2", "session-4"];
      assert.isFalse(yield* push.ready);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a phone that gives no sign for 30 days gets no more alerts", () => {
    const sessions: { seen?: number } = {};
    const { sent, layer } = setup({ current: { apns, fcm } }, {}, new Map(), sessions);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* register(push, iphone);
      yield* TestClock.adjust("29 days");
      yield* push.send(alert);
      assert.lengthOf(sent, 1);
      // Connecting is a sign, and so is registering again.
      sessions.seen = 29 * 86_400_000;
      yield* TestClock.adjust("29 days");
      yield* push.send(alert);
      assert.lengthOf(sent, 2);
      yield* register(push, iphone);
      yield* TestClock.adjust("29 days");
      yield* push.send(alert);
      assert.lengthOf(sent, 3);
      yield* TestClock.adjust("2 days");
      assert.isFalse(yield* push.ready);
      yield* push.send(alert);
      assert.lengthOf(sent, 3);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a phone from before sessions were kept registers again before it gets alerts", () => {
    const old = { devices: [{ device: iphone, registeredAt: "1970-01-01T00:00:00.000Z" }] };
    const files = new Map([["/state/harness-push-devices.json", JSON.stringify(old)]]);
    const { sent, layer } = setup({ current: { apns, fcm } }, {}, files);
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* push.send(alert);
      assert.deepStrictEqual(sent, []);
      yield* register(push, iphone);
      yield* push.send(alert);
      assert.lengthOf(sent, 1);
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
