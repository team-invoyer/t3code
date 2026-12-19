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
  project: { id: projectId, name: "BRC" },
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
        [summary("BRC-1", 5), summary("BRC-2", 6), summary("BRC-3", 2), summary("BRC-4", 5, 99)],
        { "BRC-1": CONFIRMED, "BRC-2": PENDING, "BRC-4": CONFIRMED },
      );
      return Effect.gen(function* () {
        const queue = yield* NightQueue;
        const results = yield* queue.start("2026-12-19", [
          "brc-1",
          "BRC-2",
          "BRC-3",
          "BRC-4",
          "BRC-9",
        ]);
        assert.deepStrictEqual(
          results.map((result) => [result.code, result.status]),
          [
            ["BRC-1", "started"],
            ["BRC-2", "skipped"],
            ["BRC-3", "skipped"],
            ["BRC-4", "skipped"],
            ["BRC-9", "skipped"],
          ],
        );
        assert.include(results[1]!.reason, "No coding-start confirmation");
        assert.include(results[2]!.reason, "Stage is 2");
        assert.include(results[3]!.reason, "no local project is linked");
        assert.deepStrictEqual(recorded.sessions, [
          { code: "BRC-1", title: "BRC-1 Title BRC-1", folder: "/work/brc", unattended: true },
        ]);

        // A second click the same day starts nothing twice.
        const again = yield* queue.start("2026-12-19", ["BRC-1"]);
        assert.strictEqual(again[0]?.status, "skipped");
        assert.strictEqual(recorded.sessions.length, 1);
        assert.deepStrictEqual(
          (yield* queue.runs(["2026-12-19"])).map((run) => run.threadId),
          ["session-BRC-1"],
        );
      }).pipe(Effect.provide(testLayer(tickets, recorded)));
    },
  );
});
