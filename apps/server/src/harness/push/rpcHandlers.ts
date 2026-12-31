import {
  HARNESS_PUSH_WS_METHODS as M,
  HarnessPushError,
  HarnessPushRpcs,
} from "@t3tools/contracts/harnessPush";
import * as Effect from "effect/Effect";

import type { HarnessStateError } from "../units/jsonState.ts";
import { HarnessPush } from "./HarnessPush.ts";

// Owner-only by scope: RpcAuthorization holds both methods to `access:write`.

const failed = (error: HarnessStateError) => new HarnessPushError({ detail: error.message });

/** Handlers of one connection: what it registers belongs to its session. */
export const harnessPushRpcHandlers = (currentSession: { readonly sessionId: string }) =>
  HarnessPushRpcs.toLayer(
    Effect.gen(function* () {
      const push = yield* HarnessPush;
      return HarnessPushRpcs.of({
        [M.register]: ({ leaveKey, ...device }) =>
          push.register(device, currentSession.sessionId, leaveKey).pipe(
            Effect.map((sending) => ({ sending })),
            Effect.mapError(failed),
          ),
        [M.unregister]: ({ token }) => push.unregister(token).pipe(Effect.mapError(failed)),
      });
    }),
  );
