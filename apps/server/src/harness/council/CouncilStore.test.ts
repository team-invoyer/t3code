import { assert, describe, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import { HARNESS_COUNCIL_WS_METHODS, HarnessCouncilRpcs } from "@t3tools/contracts/harnessCouncil";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import * as CouncilStore from "./CouncilStore.ts";
import { harnessCouncilRpcHandlers } from "./rpcHandlers.ts";

const review = (ticketCode: string, round = 1): CouncilStore.CouncilRecord => ({
  ticketCode,
  target: "diff",
  round,
  scores: [{ lens: "Correctness", score: 6 }],
  findings: [],
});

const services = CouncilStore.layer.pipe(Layer.provideMerge(baseLayer("t3-council-")));

const listed = Effect.gen(function* () {
  const client = yield* RpcTest.makeClient(HarnessCouncilRpcs).pipe(
    Effect.provide(harnessCouncilRpcHandlers),
  );
  return yield* client[HARNESS_COUNCIL_WS_METHODS.list]({});
});

describe("CouncilStore", () => {
  it.effect("answers only a client that may read sessions", () =>
    Effect.gen(function* () {
      const clientWith = (
        scope: typeof AuthOrchestrationReadScope | typeof AuthSettingsWriteScope,
      ) =>
        RpcTest.makeClient(HarnessCouncilRpcs.middleware(RpcScopeAuthorization)).pipe(
          Effect.provide(Layer.merge(harnessCouncilRpcHandlers, RpcAuthorization.layer([scope]))),
        );
      const reader = yield* clientWith(AuthOrchestrationReadScope);
      assert.deepStrictEqual(yield* reader[HARNESS_COUNCIL_WS_METHODS.list]({}), []);
      const other = yield* clientWith(AuthSettingsWriteScope);
      const refused = yield* other[HARNESS_COUNCIL_WS_METHODS.list]({}).pipe(Effect.flip);
      assert.strictEqual(refused._tag, "EnvironmentAuthorizationError");
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("lists newest first, a repeated round once and in its new place", () =>
    Effect.gen(function* () {
      const store = yield* CouncilStore.CouncilStore;
      assert.deepStrictEqual(yield* listed, []);
      yield* store.record(review("KAS-1"));
      yield* store.record(review("KAS-1", 2));
      const again = yield* store.record({
        ...review("KAS-1"),
        scores: [{ lens: "Correctness", score: 8 }],
      });
      assert.isTrue(again.replaced);
      const reviews = yield* listed;
      assert.deepStrictEqual(
        reviews.map(({ round, scores }) => [round, scores[0]?.score]),
        [
          [1, 8],
          [2, 6],
        ],
      );
      assert.isNull(reviews[0]!.diff);
      assert.isNull(reviews[0]!.tokens);
    }).pipe(Effect.provide(services)),
  );

  it.effect("keeps every review recorded at the same moment, and the last 200", () =>
    Effect.gen(function* () {
      const store = yield* CouncilStore.CouncilStore;
      yield* Effect.forEach(
        Array.from({ length: 205 }, (_, index) => index),
        (index) => store.record(review(`KAS-${index}`)),
        { concurrency: "unbounded" },
      );
      const reviews = yield* listed;
      assert.strictEqual(new Set(reviews.map(({ ticketCode }) => ticketCode)).size, 200);
      assert.strictEqual(reviews[0]!.ticketCode, "KAS-204");
    }).pipe(Effect.provide(services)),
  );

  it.effect("cuts long texts, says how many, and hides a token quoted from the code", () =>
    Effect.gen(function* () {
      const store = yield* CouncilStore.CouncilStore;
      const result = yield* store.record({
        ...review("KAS-1"),
        findings: [
          {
            id: "F1",
            severity: "High",
            title: "x".repeat(2_000),
            location: " ",
            verdict: "rejected",
            claim: `the seed logs in with ghp_${"a1B2".repeat(9)} and postgres://app:hunter2@db/kas`,
            reason: `${"y".repeat(490)} postgres://app:hunter2@db/kas`,
          },
        ],
      });
      assert.strictEqual(result.textsCut, 2);
      const finding = (yield* listed)[0]!.findings[0]!;
      assert.strictEqual(finding.title.length, 500);
      assert.isTrue(finding.title.endsWith("…"));
      assert.isNull(finding.location);
      assert.isNull(finding.commit);
      assert.notMatch(JSON.stringify(finding), /hunter2|a1B2a1B2/);
      assert.include(finding.claim, "the seed logs in with");
    }).pipe(Effect.provide(services)),
  );
});
