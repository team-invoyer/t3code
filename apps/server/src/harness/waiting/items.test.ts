import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { archiveCandidates, groupReady, idle, markMerged } from "../sessions/readyToArchive.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { baseLayer, recordingEngine } from "../units/testEngine.testkit.ts";
import { layer as unitBoardLayer, UnitBoard } from "../units/UnitBoard.ts";
import { noticeItems, parkedItems, signoffIn, unitBranches } from "./items.ts";

const boardLayer = unitBoardLayer.pipe(
  Layer.provide(Layer.succeed(HarnessEngine, recordingEngine().engine)),
  Layer.provideMerge(baseLayer("harness-waiting-items-")),
);

const request = (id: string, branch: string | null = `feature/${id}`) => ({
  id,
  ticket: "kas-042",
  folder: "/work/kas",
  title: `U${id}`,
  coordinatorThreadId: "coordinator",
  brief: `Do ${id}`,
  branch,
});

describe("Waiting items from the unit board", () => {
  it.effect("parked questions wait until no unit of the ticket works", () =>
    Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(request("1"));
      yield* board.request(request("2"));
      yield* board.ended({
        id: "1",
        end: "completed",
        report: "Done.\nParked questions:\n- CSV or XLSX?\n- Which list?",
        threadId: "thread-u1",
      });
      // U2 is queued behind U1 in the same folder and started when U1 ended.
      assert.deepStrictEqual(parkedItems(yield* board.records()), []);
      yield* board.ended({ id: "2", end: "completed", report: "Done. No parked questions." });
      assert.deepStrictEqual(parkedItems(yield* board.records()), [
        {
          kind: "parked",
          ticket: "KAS-042",
          questions: 2,
          units: ["U1"],
          threadId: "coordinator",
        },
      ]);
      const [first] = yield* board.records();
      assert.strictEqual(first?.threadId, "thread-u1");
      yield* board.answerParked("KAS-042");
      assert.deepStrictEqual(parkedItems(yield* board.records()), []);
    }).pipe(Effect.provide(boardLayer)),
  );

  it.effect("ready to archive: completed, thread known, nothing parked; grouped by ticket", () =>
    Effect.gen(function* () {
      const board = yield* UnitBoard;
      yield* board.request(request("1"));
      yield* board.ended({ id: "1", end: "completed", report: "Done.", threadId: "t1" });
      yield* board.request(request("2"));
      yield* board.ended({ id: "2", end: "failed", report: "Broke.", threadId: "t2" });
      yield* board.request(request("3"));
      yield* board.ended({ id: "3", end: "completed", report: "Done.\nParked: Ship Friday?" });
      yield* board.request(request("4"));
      yield* board.ended({ id: "4", end: "completed", report: "Done.", threadId: "t4" });
      const candidates = archiveCandidates(yield* board.records());
      assert.deepStrictEqual(
        candidates.map((unit) => unit.id),
        ["1", "4"],
      );
      assert.deepStrictEqual(groupReady(candidates), [
        { ticket: "KAS-042", units: ["U1", "U4"], threadIds: ["t1", "t4"] },
      ]);
      // A merge seen once stays on the board, so deleting the branch later keeps it merged.
      yield* markMerged(board, ["1"]);
      assert.deepStrictEqual(
        (yield* board.records()).filter((unit) => unit.merged).map((unit) => unit.id),
        ["1"],
      );
      // Every ended unit's branch is listed once per folder and branch.
      assert.deepStrictEqual(
        unitBranches(yield* board.records()).map((entry) => entry.branch),
        ["feature/1", "feature/2", "feature/3", "feature/4"],
      );
    }).pipe(Effect.provide(boardLayer)),
  );
});

describe("idle", () => {
  const settled = DateTime.makeUnsafe("2026-12-19T08:00:00Z");
  const shell = {
    id: ThreadId.make("t1"),
    archivedAt: null,
    deletedAt: null,
    settledAt: settled,
    pendingRuntimeRequest: null,
  } as const;
  it("is settled, unarchived and asks nothing", () => {
    assert.isTrue(idle(shell));
    assert.isFalse(idle({ ...shell, settledAt: null }));
    assert.isFalse(idle({ ...shell, archivedAt: settled }));
    assert.isFalse(
      idle({
        ...shell,
        pendingRuntimeRequest: { id: "r1", kind: "user_input", createdAt: settled },
      } as never),
    );
  });
});

describe("signoffIn", () => {
  it("finds the gate tokens the owner clicks, and nothing else", () => {
    assert.deepStrictEqual(signoffIn("Confirm smoke-pass 3f9a1c0e · 14 of 14 passed"), {
      signoff: "smoke-pass",
      token: "3f9a1c0e",
    });
    assert.deepStrictEqual(signoffIn("prod-smoke-pass a1b2c3d4 checked home and login"), {
      signoff: "prod-smoke-pass",
      token: "a1b2c3d4",
    });
    assert.deepStrictEqual(signoffIn("Push? push-confirm origin/main 0123456789ab"), {
      signoff: "push-confirm",
      token: "origin/main 0123456789ab",
    });
    assert.isNull(signoffIn("Which price list should the import use?"));
    assert.isNull(signoffIn("smoke-pass"));
  });
});

describe("Waiting items from owner notices", () => {
  it("lists each notice in its own words; a parked batch shows as its parked item instead", () => {
    const notice = {
      id: "accounts_dry:t1",
      title: "Every account is out of room",
      body: "A session waits.",
      threadId: "t1",
      since: "2026-12-19T10:00:00.000Z",
    };
    assert.deepStrictEqual(
      noticeItems([notice, { ...notice, id: "parked:KAS-042", title: "KAS-042: 2 parked" }]),
      [{ kind: "notice", ...notice }],
    );
  });
});
