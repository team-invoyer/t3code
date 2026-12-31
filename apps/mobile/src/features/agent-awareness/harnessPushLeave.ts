import {
  environmentEndpointUrl,
  fetchRemoteEnvironmentDescriptor,
} from "@t3tools/client-runtime/environment";
import { HARNESS_PUSH_LEAVE_PATH } from "@t3tools/contracts/harnessPush";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { HarnessPushLeaving } from "./harnessPushRegistration.logic";

const TIMEOUT = "10 seconds";

/**
 * Ends the alerts of a host that is gone from the app, with nothing but the key made for it: the
 * sign-in went with the host. An old address can belong to another machine now, which gets nothing.
 * True only once the host itself said so: over https, or where the phone was connected last. At
 * another plain address anyone can say it, so such a word doesn't end the asking.
 */
export const leaveHarnessHost = Effect.fn("leaveHarnessHost")(function* ({
  addresses,
  environmentId,
  leaveKey,
}: HarnessPushLeaving) {
  for (const [place, address] of addresses.entries()) {
    const left = yield* Effect.gen(function* () {
      const host = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl: address, hedge: false });
      if (host.environmentId !== environmentId) return false;
      const answer = yield* HttpClientRequest.post(
        environmentEndpointUrl(address, HARNESS_PUSH_LEAVE_PATH),
      ).pipe(
        HttpClientRequest.bodyJson({ leaveKey }),
        Effect.flatMap(HttpClient.execute),
        Effect.timeout(TIMEOUT),
      );
      return answer.status === 204;
    }).pipe(Effect.orElseSucceed(() => false));
    if (left && (place === 0 || address.startsWith("https:"))) return true;
  }
  return false;
});
