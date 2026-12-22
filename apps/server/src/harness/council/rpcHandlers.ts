import {
  HARNESS_COUNCIL_WS_METHODS,
  HarnessCouncilError,
  HarnessCouncilRpcs,
} from "@t3tools/contracts/harnessCouncil";
import * as Effect from "effect/Effect";

import { CouncilStore } from "./CouncilStore.ts";

export const harnessCouncilRpcHandlers = HarnessCouncilRpcs.toLayer(
  Effect.gen(function* () {
    const council = yield* CouncilStore;
    return HarnessCouncilRpcs.of({
      [HARNESS_COUNCIL_WS_METHODS.list]: () =>
        council.list.pipe(
          Effect.mapError((error) => new HarnessCouncilError({ detail: error.detail })),
        ),
    });
  }),
);
