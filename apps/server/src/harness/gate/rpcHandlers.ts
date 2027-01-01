import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_GATE_WS_METHODS,
  HarnessGateRpcError,
  HarnessGateRpcs,
} from "@t3tools/contracts/harnessGate";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { HarnessGate } from "./HarnessGate.ts";

const isThreadId = Schema.is(ThreadId);

export const harnessGateRpcHandlers = HarnessGateRpcs.toLayer(
  Effect.gen(function* () {
    const gate = yield* HarnessGate;
    const threads = yield* ThreadManagementService;
    return HarnessGateRpcs.of({
      // Settings cards belong to Waiting on you, not to this screen.
      [HARNESS_GATE_WS_METHODS.snapshot]: Effect.fn("HarnessGateRpcs.snapshot")(function* () {
        const { log, trusted, allows } = yield* gate.snapshot();
        const ids = new Set([...log, ...allows].map(({ threadId }) => threadId).filter(isThreadId));
        // Clients list only the open chats, and a live step's is archived once it went well.
        const titles = yield* threads.getThreadTitles([...ids]).pipe(
          Effect.map((found) => new Map(Object.entries(found))),
          Effect.catch((error) =>
            Effect.logWarning("The chats in the gate's log were not named", { error }).pipe(
              Effect.as(new Map<string, string>()),
            ),
          ),
        );
        const named = <Row extends { readonly threadId: string }>(row: Row) => {
          const title = titles.get(row.threadId);
          return title === undefined ? row : { ...row, title };
        };
        return { log: log.map(named), trusted, allows: allows.map(named) };
      }),
      [HARNESS_GATE_WS_METHODS.distrust]: ({ tool, host }) =>
        gate.distrust(tool, host).pipe(
          Effect.map((removed) => ({ removed })),
          Effect.mapError(
            (error) => new HarnessGateRpcError({ operation: "distrust", detail: error.detail }),
          ),
        ),
      [HARNESS_GATE_WS_METHODS.revokeSession]: ({ threadId }) => gate.revokeSession(threadId),
      [HARNESS_GATE_WS_METHODS.report]: ({ days }) => gate.report(days),
    });
  }),
);
