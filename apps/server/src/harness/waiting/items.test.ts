import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { archiveCandidates, groupReady, idle, markMerged } from "../sessions/readyToArchive.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { baseLayer, recordingEngine } from "../units/testEngine.testkit.ts";
import { layer as unitBoardLayer, UnitBoard } from "../units/UnitBoard.ts";
import { signoffIn } from "../steps/signoff.ts";
import { noticeItems, openNotices, parkedItems, unitBranches } from "./items.ts";
import { OwnerNotices } from "./OwnerNotices.ts";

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
    assert.strictEqual(signoffIn("Confirm smoke-pass 3f9a1c0e · 14 of 14 passed"), "smoke-pass");
    assert.strictEqual(
      signoffIn("prod-smoke-pass a1b2c3d4 checked home and login"),
      "prod-smoke-pass",
    );
    assert.strictEqual(signoffIn("Push? push-confirm origin/main 0123456789ab"), "push-confirm");
    assert.isNull(signoffIn("Which price list should the import use?"));
    assert.isNull(signoffIn("smoke-pass"));
  });
});

describe("Waiting items from owner notices", () => {
  it.effect("a chat's notice ends once the owner wrote there or it started another turn", () =>
    Effect.gen(function* () {
      const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 22, 9, minute));
      const said = at(30);
      const chat = (rest: object) => ({ archivedAt: null, deletedAt: null, ...rest });
      const shells: Record<string, object | null> = {
        quiet: chat({ latestRunRequestedAt: at(20), latestUserAuthoredMessageAt: at(10) }),
        answered: chat({ latestRunRequestedAt: at(20), latestUserAuthoredMessageAt: at(31) }),
        moved: chat({ latestRunRequestedAt: at(31), latestUserAuthoredMessageAt: at(10) }),
        archived: chat({ archivedAt: at(31) }),
        gone: null,
      };
      const notice = (id: string, threadId: string | null) => ({
        id,
        title: id,
        body: "",
        threadId,
        since: DateTime.formatIso(said),
      });
      const withdrawn: Array<string> = [];
      const open = yield* openNotices().pipe(
        Effect.provideService(OwnerNotices, {
          list: () =>
            Effect.succeed([
              ...Object.keys(shells).map((id) => notice(id, id)),
              notice("everyone", null),
              notice("parked:KAS-042", "answered"),
            ]),
          withdraw: (id: string) => Effect.sync(() => void withdrawn.push(id)),
        } as never),
        Effect.provideService(ThreadManagementService, {
          getThreadShell: (id: string) => Effect.succeed(shells[id]),
        } as never),
      );
      assert.deepStrictEqual(
        open.map(({ id }) => id),
        ["quiet", "everyone", "parked:KAS-042"],
      );
      assert.deepStrictEqual(withdrawn, ["answered", "moved", "archived", "gone"]);
    }),
  );

  it.effect("a stuck wait is its chat's own step, and only a new turn ends it", () =>
    Effect.gen(function* () {
      const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 22, 9, minute));
      const chat = (rest: object = {}) => ({
        archivedAt: null,
        deletedAt: null,
        creationSource: "web",
        lineage: { parentThreadId: null, relationshipToParent: null },
        // The owner wrote, but did not press Stop first.
        latestUserAuthoredMessageAt: at(31),
        latestRunRequestedAt: at(31),
        latestRunStartedAt: at(5),
        ...rest,
      });
      const shells: Record<string, object> = {
        chat: chat(),
        // It has no step of its own, so nothing else would say it.
        side: chat({
          lineage: { parentThreadId: "chat", relationshipToParent: "fork", sideChat: true },
        }),
        moved: chat({ latestRunStartedAt: at(31) }),
        archived: chat({ archivedAt: at(31) }),
      };
      const withdrawn: Array<string> = [];
      const open = yield* openNotices().pipe(
        Effect.provideService(OwnerNotices, {
          list: () =>
            Effect.succeed(
              Object.keys(shells).map((id) => ({
                id: `cut_stuck:${id}`,
                title: "A session is stuck waiting",
                body: "Press Stop in it, then write in it.",
                threadId: id,
                since: DateTime.formatIso(at(30)),
              })),
            ),
          withdraw: (id: string) => Effect.sync(() => void withdrawn.push(id)),
        } as never),
        Effect.provideService(ThreadManagementService, {
          getThreadShell: (id: string) => Effect.succeed(shells[id]),
        } as never),
      );
      assert.deepStrictEqual(
        open.map(({ id }) => id),
        ["cut_stuck:side"],
      );
      assert.deepStrictEqual(withdrawn, ["cut_stuck:moved", "cut_stuck:archived"]);
    }),
  );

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
