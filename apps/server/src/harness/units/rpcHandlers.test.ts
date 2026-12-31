import { HarnessTicketBoard } from "@t3tools/contracts/harnessTools";
import { HARNESS_UNIT_WS_METHODS, HarnessUnitRpcs } from "@t3tools/contracts/harnessUnits";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as RpcTest from "effect/rpc/RpcTest";

import { HarnessEngine } from "./HarnessEngine.ts";
import { harnessUnitRpcHandlers } from "./rpcHandlers.ts";
import { baseLayer, recordingEngine } from "./testEngine.testkit.ts";
import { layer as unitBoardLayer, UnitBoard } from "./UnitBoard.ts";

const encodeBoard = Schema.encodeEffect(HarnessTicketBoard);

describe("harnessUnits RPCs", () => {
  it.effect("a unit in a ticket's copy carries the repository's name", () => {
    const services = unitBoardLayer.pipe(
      Layer.provide(Layer.succeed(HarnessEngine, recordingEngine().engine)),
      Layer.provideMerge(baseLayer("harness-unit-repository-test-")),
    );
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      const unit = {
        ticket: "ACME-7",
        folder: "/t/ACME-7/admin",
        title: "U1",
        coordinatorThreadId: "coordinator",
        brief: "x",
        branch: "unit/one",
      };
      yield* board.request({ ...unit, id: "u1", worktree: true, repository: "admin" });
      yield* board.request({ ...unit, id: "u2", folder: "/work/one" });
      const client = yield* RpcTest.makeClient(HarnessUnitRpcs).pipe(
        Effect.provide(
          harnessUnitRpcHandlers(() => Effect.void).pipe(
            Layer.provide(Layer.succeed(UnitBoard, board)),
          ),
        ),
      );
      const { units } = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "ACME-7" });
      assert.deepStrictEqual(
        units.map(({ id, repository }) => [id, repository]),
        [
          ["u1", "admin"],
          ["u2", undefined],
        ],
      );
      assert.deepInclude(units[0], { threadId: null, end: null, report: null, past: false });
      // The board screen reads the same units.
      yield* board.ended({ id: "u2", end: "cancelled", report: null });
      const [ticket] = yield* board.board();
      assert.deepStrictEqual(
        (yield* encodeBoard(ticket!)).units.map(({ repository, end }) => [repository, end]),
        [
          ["admin", null],
          [undefined, "cancelled"],
        ],
      );
    }).pipe(Effect.provide(services));
  });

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
        ticket: "abc-042",
        folder: "/work/abc",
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

      const before = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "ABC-042" });
      assert.strictEqual(before.coordinatorThreadId, "coordinator");
      assert.deepStrictEqual(before.units[0]?.parked, ["VAT at checkout?", "Ship to Latvia?"]);

      const answers = [
        { unit: "u3", question: "VAT at checkout?", answer: "Per seller line" },
        { unit: "u3", question: "Ship to Latvia?", answer: null },
      ];
      const failed = yield* client[HARNESS_UNIT_WS_METHODS.answerParked]({
        ticket: "abc-042",
        answers,
      }).pipe(Effect.flip);
      assert.strictEqual(failed.reason, "not-delivered");
      const kept = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "ABC-042" });
      assert.strictEqual(kept.units[0]?.parked.length, 2);

      // Another unit parks one while the owner answers.
      yield* board.request({
        id: "u4",
        ticket: "ABC-042",
        folder: "/work/abc",
        title: "U4 Mails",
        coordinatorThreadId: "coordinator",
        brief: "Mails",
        branch: null,
      });
      const report = "Parked questions:\n1. Ship to Latvia?";
      yield* board.ended({ id: "u4", end: "completed", report });
      yield* client[HARNESS_UNIT_WS_METHODS.answerParked]({ ticket: "abc-042", answers });
      assert.strictEqual(delivered.length, 1);
      assert.strictEqual(delivered[0]?.threadId, "coordinator");
      assert.include(delivered[0]?.text, "Answer: Per seller line");
      assert.include(delivered[0]?.text, "Skipped");
      const after = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "ABC-042" });
      assert.deepStrictEqual(
        after.units.map(({ id, parked }) => [id, parked]),
        [
          ["u3", []],
          ["u4", ["Ship to Latvia?"]],
        ],
      );
      // It still waits on the owner; the answered ones can't be answered a second time.
      assert.deepStrictEqual(recorded.withdrawn, []);
      // One that stands only in the handoff is no unit's: it is delivered, and no unit's clears.
      // The message is the owner's, so it holds no sign-off token.
      yield* client[HARNESS_UNIT_WS_METHODS.answerParked]({
        ticket: "abc-042",
        answers: [
          { unit: null, question: "Ship to Latvia? (test-ok 0123456789ab)", answer: "Yes" },
        ],
      });
      assert.include(delivered.pop()?.text, "1. Ship to Latvia?\n   Answer: Yes");
      const still = yield* client[HARNESS_UNIT_WS_METHODS.ticket]({ ticket: "ABC-042" });
      assert.deepStrictEqual(still.units[1]?.parked, ["Ship to Latvia?"]);
      const again = yield* client[HARNESS_UNIT_WS_METHODS.answerParked]({
        ticket: "abc-042",
        answers,
      }).pipe(Effect.flip);
      assert.strictEqual(again.reason, "invalid");
      assert.lengthOf(delivered, 1);
      yield* client[HARNESS_UNIT_WS_METHODS.answerParked]({
        ticket: "abc-042",
        answers: [{ unit: "u4", question: "Ship to Latvia?", answer: "Yes" }],
      });
      assert.deepStrictEqual(recorded.withdrawn, ["parked:ABC-042"]);
    }).pipe(Effect.provide(services));
  });
});
