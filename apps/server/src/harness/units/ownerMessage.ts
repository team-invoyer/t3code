// oxlint-disable effecttsgo/node-builtin-import -- randomUUID only makes dispatch command ids unique; nothing replays or seeds them.
import * as NodeCrypto from "node:crypto";

import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { harnessUnitRpcHandlers } from "./rpcHandlers.ts";

/**
 * Unit RPCs whose parked answers reach the coordinator as the owner's own message, the same
 * turn typing them in the thread starts; never tagged as a Harness injection.
 */
export const layerHarnessUnitRpcs = Layer.unwrap(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return harnessUnitRpcHandlers(({ threadId, text }) => {
      const id = NodeCrypto.randomUUID();
      return orchestrator
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`harness:owner-answer:${id}`),
          threadId: ThreadId.make(threadId),
          messageId: MessageId.make(`message:harness:owner-answer:${id}`),
          text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.asVoid);
    });
  }),
);
