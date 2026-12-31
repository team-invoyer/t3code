import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  HARNESS_LIVE_WS_METHODS as L,
  HarnessLiveError,
  HarnessLiveRpcs,
} from "@t3tools/contracts/harnessLive";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import type { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import type { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import type { BaseChanges } from "../tickets/BaseChanges.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import type { TicketService } from "../tickets/TicketService.ts";
import type { HarnessEngine } from "../units/HarnessEngine.ts";
import type { HarnessStateError } from "../units/jsonState.ts";
import { LiveRuns } from "./LiveRuns.ts";
import { claimLive, reportLive, waitingSteps } from "./liveStep.ts";
import type { LiveSteps } from "./LiveSteps.ts";
import type { TestStore } from "./TestStore.ts";

/** Handlers of one connection: its own session says whether the owner's app calls. */
export const harnessLiveRpcHandlers = (currentSession: {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) =>
  HarnessLiveRpcs.toLayer(
    Effect.gen(function* () {
      const context = yield* Effect.context<
        | LiveSteps
        | TestStore
        | SqlClient.SqlClient
        | SecureRandom.SecureRandom
        | TicketService
        | ThreadManagementService
        | PullRequestService
        | PullRequestSyncReactor
        | HarnessEngine
        | BaseChanges
      >();
      const owner = () => mintOwnerConfirmation(currentSession);
      const runs = yield* LiveRuns;
      /** What this computer does for another one's ticket: only the owner's app asks for it. */
      const ownerOnly = Effect.suspend(() =>
        owner() === null
          ? Effect.fail(
              new HarnessLiveError({
                reason: "owner-confirmation-required",
                detail: "Only the owner's app does live work.",
              }),
            )
          : Effect.void,
      );
      const kept = Effect.mapError((error: HarnessStateError | HarnessLiveError) =>
        error._tag === "HarnessLiveError"
          ? error
          : new HarnessLiveError({ reason: "unexpected", detail: error.message }),
      );
      return HarnessLiveRpcs.of({
        [L.waiting]: ({ computer }) =>
          waitingSteps(owner(), computer).pipe(Effect.provide(context)),
        [L.claim]: (input) => claimLive(owner(), input).pipe(Effect.provide(context)),
        [L.report]: (input) => reportLive(owner(), input).pipe(Effect.provide(context)),
        [L.start]: (input) => Effect.andThen(ownerOnly, runs.start(input).pipe(kept)),
        [L.runs]: () => Stream.unwrap(Effect.as(ownerOnly, runs.runs)),
        [L.told]: ({ claim }) =>
          Effect.andThen(ownerOnly, runs.told(claim).pipe(kept, Effect.as({}))),
      });
    }),
  );
