import { assert, describe, it } from "@effect/vitest";
import type { TicketDetail, TicketSummary } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { parseHandoff } from "../tickets/handoff.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { baseLayer, recordingEngine } from "../units/testEngine.testkit.ts";
import { codingStartConfirmed, makeWith, NightQueue, type TicketReads } from "./NightQueue.ts";

const CONFIRMED =
  "<h2>CURRENT STATE: X</h2><p><strong>Authorization:</strong> Coding-start confirmation: Confirmed; owner said Start coding, 2026-12-18</p>";
const PENDING =
  "<h2>CURRENT STATE: X</h2><p><strong>Authorization:</strong> Coding-start confirmation: Pending</p>" +
  "<h2>SESSION HISTORY</h2><p>Authorization: Confirmed (an older, other plan)</p>";

const summary = (code: string, stage: number, projectId = 10): TicketSummary => ({
  code,
  title: `Title ${code}`,
  stage,
  stageLabel: "Label",
  blockedReason: null,
  project: { id: projectId, name: "DEF" },
  severityLabel: null,
  dailyStatusLabel: null,
  finished: false,
});

const fakeTickets = (
  planned: ReadonlyArray<TicketSummary>,
  handoffs: Record<string, string>,
): TicketReads => ({
  today: () => Effect.succeed(planned),
  get: (code) =>
    Effect.succeed({
      ...summary(code, 5),
      status: null,
      parentCode: null,
      gameplan: null,
      scope: null,
      acceptanceCriteria: null,
      testQaPlan: null,
      flowchart: null,
      estimatedHours: null,
      loggedHours: null,
      handoff: parseHandoff(handoffs[code] ?? null),
    } satisfies TicketDetail),
});

const testLayer = (tickets: TicketReads, recorded: ReturnType<typeof recordingEngine>) =>
  Layer.effect(NightQueue, makeWith(tickets)).pipe(
    Layer.provide(Layer.succeed(HarnessEngine, recorded.engine)),
    Layer.provideMerge(baseLayer("harness-night-queue-test-")),
  );

describe("NightQueue", () => {
  it("reads the coding-start confirmation from the current state only", () => {
    assert.isTrue(codingStartConfirmed(parseHandoff(CONFIRMED)));
    assert.isFalse(codingStartConfirmed(parseHandoff(PENDING)));
    assert.isFalse(codingStartConfirmed(parseHandoff(null)));
  });

  it.effect(
    "skips a ticket without a coding-start confirmation and starts the confirmed one once",
    () => {
      const recorded = recordingEngine();
      const tickets = fakeTickets(
        [summary("DEF-1", 5), summary("DEF-2", 6), summary("DEF-3", 2), summary("DEF-4", 5, 99)],
        { "DEF-1": CONFIRMED, "DEF-2": PENDING, "DEF-4": CONFIRMED },
      );
      return Effect.gen(function* () {
        const queue = yield* NightQueue;
        const results = yield* queue.start("2026-12-19", [
          "def-1",
          "DEF-2",
          "DEF-3",
          "DEF-4",
          "DEF-9",
        ]);
        assert.deepStrictEqual(
          results.map((result) => [result.code, result.status]),
          [
            ["DEF-1", "started"],
            ["DEF-2", "skipped"],
            ["DEF-3", "skipped"],
            ["DEF-4", "skipped"],
            ["DEF-9", "skipped"],
          ],
        );
        assert.strictEqual(results[1]!.reason, "No coding start");
        assert.strictEqual(results[2]!.reason, "No coding start");
        assert.include(results[3]!.reason, "is not linked");
        assert.deepStrictEqual(recorded.sessions, [
          { code: "DEF-1", title: "DEF-1 Title DEF-1", folder: "/work/def", unattended: true },
        ]);

        // A second click the same day starts nothing twice.
        const again = yield* queue.start("2026-12-19", ["DEF-1"]);
        assert.strictEqual(again[0]?.status, "skipped");
        assert.strictEqual(recorded.sessions.length, 1);
        assert.deepStrictEqual(
          (yield* queue.runs(["2026-12-19"])).map((run) => run.threadId),
          ["session-DEF-1"],
        );
      }).pipe(Effect.provide(testLayer(tickets, recorded)));
    },
  );

  const open = { code: "ABC-160", threadId: "thread-160", state: "idle" as const };

  it.effect("a ticket open in a chat is not offered and not started", () => {
    const recorded = recordingEngine();
    const engine = { ...recorded.engine, ticketCoordinators: () => Effect.succeed([open]) };
    const tickets = fakeTickets([summary("ABC-160", 6), summary("ABC-161", 6)], {
      "ABC-160": CONFIRMED,
      "ABC-161": CONFIRMED,
    });
    return Effect.gen(function* () {
      const queue = yield* NightQueue;
      assert.deepStrictEqual(
        (yield* queue.rows("2026-12-29")).map((row) => [row.code, row.queueable, row.reason]),
        [
          ["ABC-160", false, "Already open in a chat"],
          ["ABC-161", true, "Ready"],
        ],
      );
      const results = yield* queue.start("2026-12-29", ["ABC-160", "ABC-161"]);
      assert.deepStrictEqual(
        results.map((result) => [result.code, result.status, result.reason]),
        [
          ["ABC-160", "skipped", "Already open in a chat"],
          ["ABC-161", "started", "Started."],
        ],
      );
      assert.deepStrictEqual(
        recorded.sessions.map((session) => session.code),
        ["ABC-161"],
      );
    }).pipe(Effect.provide(testLayer(tickets, { ...recorded, engine })));
  });

  it.effect("a computer that can't start a chat offers no ticket and says why", () => {
    const recorded = recordingEngine();
    const why = "This computer has none of your Claude rules.";
    const engine = { ...recorded.engine, whyNoStart: () => Effect.succeed(why) };
    const tickets = fakeTickets([summary("ABC-160", 6), summary("ABC-161", 2)], {
      "ABC-160": CONFIRMED,
    });
    return Effect.gen(function* () {
      const queue = yield* NightQueue;
      const [ready, early] = yield* queue.rows("2026-12-29");
      assert.deepInclude(ready, { queueable: false, reason: why });
      assert.strictEqual(early!.reason, "No coding start");
      const [result] = yield* queue.start("2026-12-29", ["ABC-160"]);
      assert.deepInclude(result, { status: "skipped", reason: why });
      assert.deepStrictEqual(recorded.sessions, []);
    }).pipe(Effect.provide(testLayer(tickets, { ...recorded, engine })));
  });

  it.effect("a chat opened while the queue starts its tickets is not doubled", () => {
    const recorded = recordingEngine();
    // The owner opens the second ticket by hand while the queue is starting the first.
    const engine = {
      ...recorded.engine,
      ticketCoordinators: () => Effect.sync(() => (recorded.sessions.length > 0 ? [open] : [])),
    };
    const tickets = fakeTickets([summary("ABC-159", 6), summary("ABC-160", 6)], {
      "ABC-159": CONFIRMED,
      "ABC-160": CONFIRMED,
    });
    return Effect.gen(function* () {
      const queue = yield* NightQueue;
      const results = yield* queue.start("2026-12-29", ["ABC-159", "ABC-160"]);
      assert.deepStrictEqual(
        results.map((result) => [result.code, result.status, result.reason]),
        [
          ["ABC-159", "started", "Started."],
          ["ABC-160", "skipped", "Already open in a chat"],
        ],
      );
      assert.deepStrictEqual(
        (yield* queue.runs(["2026-12-29"])).map((run) => run.code),
        ["ABC-159"],
      );
    }).pipe(Effect.provide(testLayer(tickets, { ...recorded, engine })));
  });
});
