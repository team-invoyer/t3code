import {
  environmentEndpointUrl,
  fetchRemoteEnvironmentDescriptor,
} from "@t3tools/client-runtime/environment";
import { HARNESS_PUSH_LEAVE_PATH } from "@t3tools/contracts/harnessPush";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { HarnessPushHolder } from "./harnessPushRegistration.logic";

const TIMEOUT = "10 seconds";

/**
 * Ends the alerts of a host that is gone from the app, with nothing but this phone's tokens: the
 * sign-in went with the host. An old address can belong to another machine now, which gets nothing.
 */
export const leaveHarnessHost = Effect.fn("leaveHarnessHost")(function* (
  holder: HarnessPushHolder,
) {
  for (const address of holder.addresses) {
    const left = yield* Effect.gen(function* () {
      const host = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl: address, hedge: false });
      if (host.environmentId !== holder.environmentId) return false;
      for (const token of [holder.token, ...(holder.older ?? [])]) {
        const answer = yield* HttpClientRequest.post(
          environmentEndpointUrl(address, HARNESS_PUSH_LEAVE_PATH),
        ).pipe(
          HttpClientRequest.bodyJson({ token }),
          Effect.flatMap(HttpClient.execute),
          Effect.timeout(TIMEOUT),
        );
        if (answer.status !== 204) return false;
      }
      return true;
    }).pipe(Effect.orElseSucceed(() => false));
    if (left) return true;
  }
  return false;
});
