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

it.effect("a phone ends its own alerts by its token, and learns nothing about any other", () => {
  const files = new Map<string, string>();
  return Effect.gen(function* () {
    const push = yield* HarnessPush;
    yield* push.register({ platform: "android", token: "phone-a" }, "session-a");
    yield* push.register({ platform: "android", token: "phone-b" }, "session-b");
    const known = yield* leave('{"token":" phone-a "}');
    assert.deepStrictEqual(known, [204, ""]);
    assert.deepStrictEqual(yield* leave('{"token":"nobody"}'), known);
    for (const wrong of ["", "{}", '{"token":""}', '{"token":["phone-b"]}', "[]"]) {
      assert.strictEqual((yield* leave(wrong))[0], 400, wrong);
    }
    const long = JSON.stringify({ token: "phone-b", more: "x".repeat(64 * 1024) });
    assert.strictEqual((yield* leave(long))[0], 400);
    assert.notInclude(files.get(PHONES), "phone-a");
    assert.include(files.get(PHONES), "phone-b");
  }).pipe(Effect.provide(served(files)));
});

it.effect("a phone whose alerts could not be ended has to ask again", () =>
  Effect.gen(function* () {
    assert.strictEqual((yield* leave('{"token":"phone-b"}'))[0], 503);
  }).pipe(Effect.provide(served(new Map([[PHONES, "{"]])))),
);
