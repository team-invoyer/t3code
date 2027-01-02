import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isRequestOver } from "@t3tools/client-runtime/state/thread-requests";
import * as AsyncResult from "effect/reactivity/AsyncResult";

/** Another window answered first, or the chat ended the request: its card goes by itself. */
export const passOverRequest = (
  result: AtomCommandResult<unknown, unknown>,
): AtomCommandResult<unknown, unknown> =>
  result._tag === "Failure" && isRequestOver(squashAtomCommandFailure(result))
    ? AsyncResult.success(null)
    : result;
