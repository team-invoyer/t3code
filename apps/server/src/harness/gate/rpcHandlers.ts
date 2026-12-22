import {
  HARNESS_GATE_WS_METHODS,
  HarnessGateRpcError,
  HarnessGateRpcs,
} from "@t3tools/contracts/harnessGate";
import * as Effect from "effect/Effect";

import { HarnessGate } from "./HarnessGate.ts";

export const harnessGateRpcHandlers = HarnessGateRpcs.toLayer(
  Effect.gen(function* () {
    const gate = yield* HarnessGate;
    return HarnessGateRpcs.of({
      // Settings cards belong to Waiting on you, not to this screen.
      [HARNESS_GATE_WS_METHODS.snapshot]: () =>
        gate.snapshot().pipe(Effect.map(({ log, trusted, allows }) => ({ log, trusted, allows }))),
      [HARNESS_GATE_WS_METHODS.distrust]: ({ tool, host }) =>
        gate.distrust(tool, host).pipe(
          Effect.map((removed) => ({ removed })),
          Effect.mapError(
            (error) => new HarnessGateRpcError({ operation: "distrust", detail: error.detail }),
          ),
        ),
      [HARNESS_GATE_WS_METHODS.revokeSession]: ({ threadId }) => gate.resetSession(threadId),
      [HARNESS_GATE_WS_METHODS.report]: ({ days }) => gate.report(days),
    });
  }),
);
