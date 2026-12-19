import { HARNESS_UNIT_WS_METHODS, HarnessUnitRpcs } from "@t3tools/contracts/harnessUnits";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import { HarnessEngine } from "./HarnessEngine.ts";
import { harnessUnitRpcHandlers } from "./rpcHandlers.ts";
import { baseLayer, recordingEngine } from "./testEngine.testkit.ts";
import { layer as unitBoardLayer, UnitBoard } from "./UnitBoard.ts";

describe("harnessUnits RPCs", () => {
  it.effect("sends every answer in one message and clears the questions only once sent", () => {
    const recorded = recordingEngine();
    const delivered: Array<{ threadId: string; text: string }> = [];
    let failNext = true;
    const handlers = harnessUnitRpcHandlers((input) =>
      failNext
        ? Effect.sync(() => {
            failNext = false;
          }).pipe(Effect.andThen(Effect.fail({ message: "thread is gone" })))
        : Effect.sync(() => {
            delivered.push(input);
          }),
    );
    const services = unitBoardLayer.pipe(
      Layer.provide(Layer.succeed(HarnessEngine, recorded.engine)),
      Layer.provideMerge(baseLayer("harness-unit-rpc-test-")),
    );
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request({
        id: "u3",
        ticket: "kas-042",
        folder: "/work/kas",
        title: "U3 Cart",
        coordinatorThreadId: "coordinator",
        brief: "Cart",
        branch: null,
      });
      yield* board.ended({
        id: "u3",
        end: "completed",
        report: "Rest done.\nParked questions:\n1. VAT at checkout?\n2. Ship to Latvia?",
      });
      const client = yield* RpcTest.makeClient(HarnessUnitRpcs).pipe(
        Effect.provide(handlers.pipe(Layer.provide(Layer.succeed(UnitBoard, board)))),
      );

      const before = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "KAS-042" });
      assert.strictEqual(before.coordinatorThreadId, "coordinator");
      assert.deepStrictEqual(before.units[0]?.parked, ["VAT at checkout?", "Ship to Latvia?"]);

      const answers = [
        { question: "VAT at checkout?", answer: "Per seller line" },
        { question: "Ship to Latvia?", answer: null },
      ];
      const failed = yield* client[HARNESS_UNIT_WS_METHODS.answerParked]({
        ticket: "kas-042",
        answers,
      }).pipe(Effect.flip);
      assert.strictEqual(failed.reason, "not-delivered");
      const kept = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "KAS-042" });
      assert.strictEqual(kept.units[0]?.parked.length, 2);

      yield* client[HARNESS_UNIT_WS_METHODS.answerParked]({ ticket: "kas-042", answers });
      assert.strictEqual(delivered.length, 1);
      assert.strictEqual(delivered[0]?.threadId, "coordinator");
      assert.include(delivered[0]?.text, "Answer: Per seller line");
      assert.include(delivered[0]?.text, "Skipped");
      const after = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "KAS-042" });
      assert.deepStrictEqual(after.units[0]?.parked, []);
    }).pipe(Effect.provide(services));
  });
});
