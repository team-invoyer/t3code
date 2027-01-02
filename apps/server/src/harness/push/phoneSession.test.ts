import { assert, describe, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as AuthSessions from "../../persistence/AuthSessions.ts";
import { layerStore } from "../questions/askedQuestions.testkit.ts";
import { phoneSession } from "./phoneSession.ts";

const OWNER = [AuthOrchestrationReadScope, AuthAccessWriteScope];
const days = (count: number) => DateTime.makeUnsafe(count * 86_400_000);

const pair = Effect.fnUntraced(function* (
  id: string,
  over: {
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly key?: string;
    readonly from?: number;
    readonly until?: number;
  } = {},
) {
  const { scopes = OWNER, key, from = 0, until = 30 } = over;
  yield* (yield* AuthSessions.AuthSessionRepository).create({
    sessionId: AuthSessionId.make(id),
    subject: "one-time-token",
    scopes: [...scopes],
    method: "dpop-access-token",
    client: {
      label: null,
      ipAddress: null,
      userAgent: null,
      deviceType: "mobile",
      os: null,
      browser: null,
    },
    issuedAt: days(from),
    expiresAt: days(until),
    ...(key === undefined ? {} : { proofKeyThumbprint: key }),
  });
});

const environment = AuthSessions.layer.pipe(Layer.provideMerge(layerStore));

describe("the session of a phone", () => {
  it.effect("holds until it is revoked, also expired, and says when the phone was last there", () =>
    Effect.gen(function* () {
      const sessions = yield* AuthSessions.AuthSessionRepository;
      const sessionId = AuthSessionId.make("phone");
      assert.isNull(yield* phoneSession("phone"), "nobody knows it");
      yield* pair("phone");
      assert.deepStrictEqual(yield* phoneSession("phone"), { lastSeen: null });
      yield* sessions.setLastConnectedAt({ sessionId, lastConnectedAt: days(2) });
      assert.deepStrictEqual(yield* phoneSession("phone"), { lastSeen: 2 * 86_400_000 });
      // Over T3 Connect one lasts an hour, and the phone is in a pocket.
      yield* TestClock.adjust("31 days");
      assert.deepStrictEqual(yield* phoneSession("phone"), { lastSeen: 2 * 86_400_000 });
      yield* pair("another", { until: 60 });
      yield* sessions.revoke({
        sessionId: AuthSessionId.make("another"),
        revokedAt: days(30),
      });
      assert.isNull(yield* phoneSession("another"), "it was revoked");
    }).pipe(Effect.provide(environment)),
  );

  it.effect("is over once it, or a newer one of the same phone, may not write", () =>
    Effect.gen(function* () {
      const sessions = yield* AuthSessions.AuthSessionRepository;
      yield* pair("reader", { scopes: [AuthOrchestrationReadScope] });
      assert.isNull(yield* phoneSession("reader"));
      yield* pair("first", { key: "phone-key" });
      yield* pair("other-phone", { key: "other-key", scopes: [AuthOrchestrationReadScope] });
      assert.isNotNull(yield* phoneSession("first"));
      yield* pair("second", {
        key: "phone-key",
        from: 1,
        until: 31,
        scopes: [AuthOrchestrationReadScope],
      });
      assert.isNull(yield* phoneSession("first"));
      yield* TestClock.adjust("40 days");
      assert.isNull(yield* phoneSession("first"), "with fewer rights it stays, also expired");
      // Taken back, the newer one says nothing any more.
      yield* sessions.revoke({ sessionId: AuthSessionId.make("second"), revokedAt: days(1) });
      assert.isNotNull(yield* phoneSession("first"));
    }).pipe(Effect.provide(environment)),
  );
});
