import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { assert, it } from "@effect/vitest";
import { HARNESS_PUSH_LEAVE_PATH } from "@t3tools/contracts/harnessPush";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";

import { layer as ownerNoticesLayer } from "../waiting/OwnerNotices.ts";
import { HarnessPush, layer as pushLayer } from "./HarnessPush.ts";
import { layer as leaveRoute } from "./leaveRoute.ts";
import { memoryState } from "./memoryState.testkit.ts";
import { layer as transportLayer } from "./transport.ts";

const PHONES = "/state/harness-push-devices.json";

const served = (files: Map<string, string>) =>
  HttpRouter.serve(leaveRoute, { disableListenLog: true, disableLogger: true }).pipe(
    Layer.provideMerge(
      pushLayer({
        config: Effect.succeed({ apns: null, fcm: null }),
        environmentId: Effect.succeed("env-1"),
        session: () => Effect.succeed({ lastSeen: null }),
      }).pipe(
        Layer.provide(transportLayer),
        Layer.provide(ownerNoticesLayer),
        Layer.provide(memoryState(files)),
      ),
    ),
    Layer.provideMerge(NodeHttpServer.layerTest),
  );

const leave = Effect.fnUntraced(function* (body: string) {
  const answer = yield* HttpClient.post(HARNESS_PUSH_LEAVE_PATH, {
    body: HttpBody.text(body, "application/json"),
  });
  return [answer.status, yield* answer.text] as const;
});

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);

it.effect(
  "a phone ends the registration it made with its key, and learns nothing of any other",
  () => {
    const files = new Map<string, string>();
    return Effect.gen(function* () {
      const push = yield* HarnessPush;
      yield* push.register({ platform: "android", token: "phone-a" }, "session-a", KEY_A);
      yield* push.register({ platform: "android", token: "phone-b" }, "session-b", KEY_B);
      // From an app of before the key.
      yield* push.register({ platform: "android", token: "phone-c" }, "session-c");
      for (const key of [KEY_A, KEY_B]) assert.notInclude(files.get(PHONES), key);
      const known = yield* leave(JSON.stringify({ leaveKey: KEY_A }));
      assert.deepStrictEqual(known, [204, ""]);
      assert.deepStrictEqual(yield* leave(JSON.stringify({ leaveKey: "c".repeat(64) })), known);
      for (const wrong of [
        "",
        "{}",
        "[]",
        // Nobody ends alerts by a phone's token.
        '{"token":"phone-b"}',
        '{"leaveKey":""}',
        JSON.stringify({ leaveKey: [KEY_B] }),
        JSON.stringify({ leaveKey: KEY_B.toUpperCase() }),
        JSON.stringify({ leaveKey: KEY_B, more: "x".repeat(64 * 1024) }),
      ]) {
        assert.strictEqual((yield* leave(wrong))[0], 400, wrong.slice(0, 80));
      }
      assert.notInclude(files.get(PHONES), "phone-a");
      assert.include(files.get(PHONES), "phone-b");
      assert.include(files.get(PHONES), "phone-c");
    }).pipe(Effect.provide(served(files)));
  },
);

it.effect("a phone whose alerts could not be ended has to ask again", () =>
  Effect.gen(function* () {
    assert.strictEqual((yield* leave(JSON.stringify({ leaveKey: KEY_B })))[0], 503);
  }).pipe(Effect.provide(served(new Map([[PHONES, "{"]])))),
);
