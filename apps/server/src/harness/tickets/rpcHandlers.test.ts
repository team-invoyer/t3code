import { assert, describe, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  TICKET_WS_METHODS as M,
  TicketError,
  TicketRpcs,
  type TicketDetail,
  type TicketSummary,
} from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as TestClock from "effect/testing/TestClock";

import { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { HarnessEngine, HarnessEngineError } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import { ticketRpcHandlers } from "./rpcHandlers.ts";
import { TicketService } from "./TicketService.ts";

const PLANNED: TicketSummary = {
  code: "INVR-1",
  title: "Planned",
  stage: 6,
  stageLabel: "In development",
  blockedReason: null,
  project: null,
  severityLabel: "High",
  dailyStatusLabel: "Planned",
  finished: false,
};

const detail = (code: string, stage: number): TicketDetail => ({
  code,
  title: `Task ${code}`,
  stage,
  stageLabel: "In development",
  blockedReason: null,
  status: null,
  project: null,
  parentCode: null,
  gameplan: null,
  scope: null,
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: null,
  loggedHours: null,
  handoff: {
    blocks: [],
    parked: [],
    deviations: [],
    nextAction: null,
    authorizationConfirmed: true,
  },
});

const unplanned = (code: string, stage: number, authorizationConfirmed: boolean) => ({
  ...PLANNED,
  code,
  title: `Task ${code}`,
  stage,
  severityLabel: null,
  dailyStatusLabel: null,
  authorizationConfirmed,
  planned: false,
});

/** `INVR-404` cannot be read. `plan` and `open` may change while a test runs. */
const setup = (open: ReadonlyArray<string> | "fails") => {
  const reads: Array<string> = [];
  const state = { plan: [PLANNED], open, coordinatorReads: 0, active: 0, mostActive: 0 };
  const stages: Record<string, number> = { "INVR-3": 3 };
  const handlers = ticketRpcHandlers({
    sessionId: "client",
    scopes: [AuthOrchestrationReadScope],
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HarnessEngine, {
          ...recordingEngine().engine,
          ticketCoordinators: () =>
            Effect.suspend(() => {
              state.coordinatorReads += 1;
              return state.open === "fails"
                ? Effect.fail(
                    new HarnessEngineError({ operation: "ticketCoordinators", detail: "down" }),
                  )
                : Effect.succeed(
                    state.open.map((code) => ({
                      code,
                      threadId: `thread-${code}`,
                      state: "idle" as const,
                    })),
                  );
            }),
        }),
        Layer.succeed(TicketService, {
          today: () => Effect.sync(() => state.plan),
          get: (code: string) =>
            Effect.gen(function* () {
              reads.push(code);
              state.active += 1;
              state.mostActive = Math.max(state.mostActive, state.active);
              yield* Effect.yieldNow;
              state.active -= 1;
              if (code === "INVR-404") {
                return yield* new TicketError({
                  operation: "get",
                  reason: "not-found",
                  detail: "No such task.",
                });
              }
              return detail(code, stages[code] ?? 6);
            }),
        } as never),
        Layer.succeed(PullRequestSyncReactor, {} as never),
        Layer.succeed(ThreadManagementService, {} as never),
        Layer.succeed(PullRequestService, {} as never),
      ),
    ),
  );
  return { handlers, reads, state, stages };
};

const client = RpcTest.makeClient(TicketRpcs);
const date = "2026-12-22";

describe("tickets.today", () => {
  it.effect("adds the open sessions' tickets that are not on the day's plan", () => {
    const { handlers, reads } = setup(["INVR-1", "INVR-2", "INVR-404", "INVR-3"]);
    return Effect.gen(function* () {
      const today = (yield* client)[M.ticketsToday];
      assert.deepStrictEqual(yield* today({ date, withOpen: true }), [
        PLANNED,
        unplanned("INVR-2", 6, true),
        unplanned("INVR-3", 3, false),
      ]);
      assert.deepStrictEqual(reads, ["INVR-2", "INVR-404", "INVR-3"]);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  });

  it.effect("answers the plan alone without the flag and asks for no sessions", () => {
    const { handlers, reads, state } = setup(["INVR-2"]);
    return Effect.gen(function* () {
      const today = (yield* client)[M.ticketsToday];
      assert.deepStrictEqual(yield* today({ date }), [PLANNED]);
      assert.deepStrictEqual(reads, []);
      assert.strictEqual(state.coordinatorReads, 0);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  });

  it.effect("keeps the plan when the sessions cannot be listed", () => {
    const { handlers } = setup("fails");
    return Effect.gen(function* () {
      const today = (yield* client)[M.ticketsToday];
      assert.deepStrictEqual(yield* today({ date, withOpen: true }), [PLANNED]);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  });

  it.effect("reads an unplanned ticket once a minute, four at a time, failures included", () => {
    const codes = ["INVR-404", "INVR-2", "INVR-3", "INVR-4", "INVR-5", "INVR-6"];
    const { handlers, reads, state } = setup(codes);
    return Effect.gen(function* () {
      const today = (yield* client)[M.ticketsToday];
      yield* today({ date, withOpen: true });
      assert.strictEqual(state.mostActive, 4);
      yield* TestClock.adjust("59 seconds");
      yield* today({ date, withOpen: true });
      assert.lengthOf(reads, codes.length);

      yield* TestClock.adjust("1 second");
      yield* today({ date, withOpen: true });
      assert.lengthOf(reads, codes.length * 2);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  });

  it.effect("shows the stage of a ticket opened since the kept read", () => {
    const { handlers, stages } = setup(["INVR-2"]);
    return Effect.gen(function* () {
      const rpc = yield* client;
      yield* rpc[M.ticketsToday]({ date, withOpen: true });
      stages["INVR-2"] = 9;
      yield* rpc[M.ticketsGet]({ code: "INVR-2" });
      assert.deepStrictEqual(yield* rpc[M.ticketsToday]({ date, withOpen: true }), [
        PLANNED,
        unplanned("INVR-2", 9, false),
      ]);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  });

  it.effect("follows the plan, not the kept read, when the day turns over", () => {
    const { handlers, state } = setup(["INVR-1", "INVR-2"]);
    return Effect.gen(function* () {
      const today = (yield* client)[M.ticketsToday];
      yield* today({ date, withOpen: true });
      const tomorrow = { ...PLANNED, code: "INVR-2", title: "Planned now" };
      state.plan = [tomorrow];
      const next = yield* today({ date: "2026-12-23", withOpen: true });
      assert.deepStrictEqual(next, [tomorrow, unplanned("INVR-1", 6, true)]);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  });
});
