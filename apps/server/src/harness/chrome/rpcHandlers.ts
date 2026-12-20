import {
  HARNESS_CHROME_WS_METHODS as M,
  HarnessChromeRpcs,
} from "@t3tools/contracts/harnessChrome";
import * as Effect from "effect/Effect";

import { ChromeMirror } from "./ChromeMirror.ts";

export const harnessChromeRpcHandlers = HarnessChromeRpcs.toLayer(
  Effect.gen(function* () {
    const mirror = yield* ChromeMirror;
    return { [M.mirror]: ({ tabId }) => mirror.watch(tabId) };
  }),
);
