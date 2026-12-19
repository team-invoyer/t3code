import {
  HARNESS_SESSIONS_WS_METHODS,
  HarnessSessionsError,
  HarnessSessionsRpcs,
} from "@t3tools/contracts/harnessSessions";
import * as Effect from "effect/Effect";

import { AccountRouter } from "../accounts/AccountRouter.ts";

/** Accounts carry no tokens here: only labels, meters and where each thread runs. */
export const harnessSessionsRpcHandlers = HarnessSessionsRpcs.toLayer(
  Effect.gen(function* () {
    const router = yield* AccountRouter;
    return HarnessSessionsRpcs.of({
      [HARNESS_SESSIONS_WS_METHODS.accounts]: () =>
        Effect.all([router.list(), router.placements()]).pipe(
          Effect.map(([accounts, placements]) => ({
            accounts: accounts.map((account) => ({
              id: account.id,
              label: account.label,
              reservedFor: account.reservedFor,
              fill: account.meter.fiveHour?.utilization ?? null,
              status: account.meter.status,
            })),
            placements: Object.entries(placements).map(([threadId, placement]) => ({
              threadId,
              accountId: placement.accountId,
              pinned: placement.pinned,
            })),
          })),
          Effect.mapError((error) => new HarnessSessionsError({ detail: error.message })),
        ),
    });
  }),
);
