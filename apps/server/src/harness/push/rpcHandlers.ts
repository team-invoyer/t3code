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

const makeHarnessPushHandlers = Effect.gen(function* () {
  const push = yield* HarnessPush;
  return HarnessPushRpcs.of({
    [M.register]: (device) =>
      push.register(device).pipe(
        Effect.map((sending) => ({ sending })),
        Effect.mapError(failed),
      ),
    [M.unregister]: ({ token }) => push.unregister(token).pipe(Effect.mapError(failed)),
  });
});

export const harnessPushRpcHandlers = HarnessPushRpcs.toLayer(makeHarnessPushHandlers);
