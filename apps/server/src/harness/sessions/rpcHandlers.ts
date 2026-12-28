import {
  HARNESS_SESSIONS_WS_METHODS,
  HarnessSessionsError,
  HarnessSessionsRpcs,
} from "@t3tools/contracts/harnessSessions";
import * as Effect from "effect/Effect";

import type { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { AccountRouter, nowSeconds } from "../accounts/AccountRouter.ts";
import { currentMeter } from "../accounts/meter.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import type { UnitBoard } from "../units/UnitBoard.ts";
import type { UnitMerges } from "../units/UnitMerges.ts";
import { readyToArchive } from "./readyToArchive.ts";

/** Accounts carry no tokens here: only labels, meters and where each thread runs. */
export const harnessSessionsRpcHandlers = HarnessSessionsRpcs.toLayer(
  Effect.gen(function* () {
    const router = yield* AccountRouter;
    const nextSteps = yield* NextSteps;
    const archiveContext = yield* Effect.context<
      UnitBoard | UnitMerges | ThreadManagementService
    >();
    return HarnessSessionsRpcs.of({
      [HARNESS_SESSIONS_WS_METHODS.nextSteps]: () => nextSteps.changes,
      [HARNESS_SESSIONS_WS_METHODS.accounts]: () =>
        Effect.all([router.list(), router.placements(), nowSeconds]).pipe(
          Effect.map(([accounts, placements, now]) => ({
            accounts: accounts.map((account) => {
              const { fiveHour, status } = currentMeter(account.meter, now);
              return {
                id: account.id,
                label: account.label,
                reservedFor: account.reservedFor,
                fill: fiveHour?.utilization ?? null,
                status,
              };
            }),
            placements: Object.entries(placements).map(([threadId, placement]) => ({
              threadId,
              accountId: placement.accountId,
              pinned: placement.pinned,
            })),
          })),
          Effect.mapError((error) => new HarnessSessionsError({ detail: error.message })),
        ),
      [HARNESS_SESSIONS_WS_METHODS.readyToArchive]: () =>
        readyToArchive().pipe(
          Effect.provide(archiveContext),
          Effect.mapError((error) => new HarnessSessionsError({ detail: error.message })),
        ),
    });
  }),
);
