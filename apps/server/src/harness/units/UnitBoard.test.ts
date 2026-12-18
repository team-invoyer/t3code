import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { column, parkedQuestions } from "./board.ts";
import { HarnessEngine } from "./HarnessEngine.ts";
import { layer as unitBoardLayer, UnitBoard, type UnitRequest } from "./UnitBoard.ts";
import { baseLayer, recordingEngine } from "./testEngine.testkit.ts";

const unit = (id: string, folder = "/work/invr"): UnitRequest => ({
  id,
  ticket: "invr-595",
  folder,
  title: `Unit ${id}`,
  coordinatorThreadId: "coordinator",
  brief: `Do ${id}`,
  branch: `feature/${id}`,
});

const testLayer = (recorded: ReturnType<typeof recordingEngine>) =>
  unitBoardLayer.pipe(
    Layer.provide(Layer.succeed(HarnessEngine, recorded.engine)),
    Layer.provideMerge(baseLayer("harness-units-test-")),
  );

describe("parkedQuestions", () => {
  it("reads the questions a report parks, and none when it says so", () => {
    assert.deepStrictEqual(parkedQuestions("Parked questions: none"), []);
    assert.deepStrictEqual(parkedQuestions("- **Parked:** 0"), []);
    assert.deepStrictEqual(parkedQuestions("No parked questions."), []);
    assert.deepStrictEqual(parkedQuestions("All good.\nParked questions:\nnothing else"), []);
    assert.deepStrictEqual(parkedQuestions("Done.\n- Parked 1 question: CSV or XLSX?"), [
      "CSV or XLSX?",
    ]);
    assert.deepStrictEqual(
      parkedQuestions(
        "Implemented.\n## Parked questions\n1. CSV or XLSX?\n2. **Which list?**\n\nEnd",
      ),
      ["CSV or XLSX?", "Which list?"],
    );
  });

  it("puts a unit in the column its state, report and merge say", () => {
    const base = { working: false, queued: false, merged: false } as const;
    assert.strictEqual(
      column({ ...base, working: true, end: null, report: null }).column,
      "working",
    );
    assert.strictEqual(
      column({ ...base, end: "completed", report: "Tests green." }).column,
      "done",
    );
    assert.strictEqual(
      column({ ...base, end: "completed", report: "Done.\nParked: which list?" }).column,
      "parked",
    );
    assert.strictEqual(column({ ...base, end: "interrupted", report: "Done." }).column, "parked");
    assert.strictEqual(column({ ...base, end: "completed", report: null }).column, "parked");
    assert.strictEqual(
      column({ ...base, merged: true, end: "completed", report: "x" }).column,
      "merged",
    );
  });
});

describe("UnitBoard", () => {
  it.effect("queues a second unit of the same ticket folder while one works", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      assert.strictEqual(yield* board.request(unit("u1")), "started");
      assert.strictEqual(yield* board.request(unit("u2")), "queued");
      // A retried request neither starts nor queues it twice.
      assert.strictEqual(yield* board.request(unit("u2")), "queued");
      assert.strictEqual(yield* board.request(unit("other", "/work/elsewhere")), "started");
      assert.deepStrictEqual(recorded.launched, []);

      yield* board.ended({ id: "u1", end: "completed", report: "Implemented, tests green." });
      assert.deepStrictEqual(
        recorded.launched.map((entry) => entry.id),
        ["u2"],
      );
      // Ending u1 again (a late duplicate event) must not start anything else.
      yield* board.ended({ id: "u1", end: "completed", report: "again" });
      assert.strictEqual(recorded.launched.length, 1);
      assert.strictEqual(yield* board.request(unit("u3")), "queued");

      const [ticket] = yield* board.board();
      assert.strictEqual(ticket?.ticket, "INVR-595");
      assert.deepStrictEqual(
        ticket?.units.map((entry) => [entry.id, entry.column]),
        [
          ["u1", "done"],
          ["u2", "working"],
          ["other", "working"],
          ["u3", "working"],
        ],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a unit that cannot start frees its folder for the next one", () => {
    const recorded = recordingEngine({ failLaunchOf: "u2" });
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(unit("u1"));
      yield* board.request(unit("u2"));
      yield* board.request(unit("u3"));
      yield* board.ended({ id: "u1", end: "completed", report: "Done." });
      assert.deepStrictEqual(
        recorded.launched.map((entry) => entry.id),
        ["u3"],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a batch that could not be delivered is offered again", () => {
    const recorded = recordingEngine({ failNotifies: 1 });
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(unit("u1"));
      yield* board.ended({ id: "u1", end: "completed", report: "Done.\nParked: CSV or XLSX?" });
      assert.deepStrictEqual(recorded.notified, []);
      yield* board.request(unit("u2"));
      yield* board.ended({ id: "u2", end: "completed", report: "Done. No parked questions." });
      assert.strictEqual(recorded.notified[0]?.title, "INVR-595: 1 parked question");
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("three parked questions reach the owner as one batched item", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(unit("u1"));
      yield* board.request(unit("u2"));
      yield* board.ended({
        id: "u1",
        end: "completed",
        report: "Implemented.\nParked questions:\n- CSV or XLSX?\n- Which price list?",
      });
      // u2 still works, so nothing goes out yet.
      assert.deepStrictEqual(recorded.notified, []);
      yield* board.ended({
        id: "u2",
        end: "completed",
        report: "Done.\nParked: Round up or down?",
      });
      assert.strictEqual(recorded.notified.length, 1);
      const [item] = recorded.notified;
      assert.strictEqual(item?.topic, "parked:INVR-595");
      assert.strictEqual(item?.title, "INVR-595: 3 parked questions");
      assert.strictEqual(item?.body.split("\n").length, 3);
      assert.include(item?.body ?? "", "Unit u2: Round up or down?");

      // Nothing new parked: no second notification. Answering clears the list.
      yield* board.request(unit("u4"));
      yield* board.ended({ id: "u4", end: "completed", report: "Done. No parked questions." });
      assert.strictEqual(recorded.notified.length, 1);
      yield* board.answerParked("INVR-595");
      yield* board.request(unit("u5"));
      yield* board.ended({ id: "u5", end: "completed", report: "Done.\nParked: Ship Friday?" });
      assert.strictEqual(recorded.notified.length, 2);
      assert.strictEqual(recorded.notified[1]?.title, "INVR-595: 1 parked question");
    }).pipe(Effect.provide(testLayer(recorded)));
  });
});
