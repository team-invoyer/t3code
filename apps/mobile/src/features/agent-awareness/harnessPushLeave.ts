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
 * Ends the alerts of a host that is gone from the app, with nothing but the keys made for it: the
 * sign-in went with the host. An old address can belong to another machine now, which gets nothing.
 * It asks over https, or where the phone was connected last. Only an answer over https is surely the
 * host's own: at a plain address anyone could say that all is done, so there it is told again later.
 */
export const leaveHarnessHost = Effect.fn("leaveHarnessHost")(function* ({
  addresses,
  environmentId,
  leaveKeys,
}: HarnessPushLeaving) {
  const own = addresses.filter((address, place) => place === 0 || address.startsWith("https:"));
  for (const address of own) {
    const left = yield* Effect.gen(function* () {
      const host = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl: address, hedge: false });
      if (host.environmentId !== environmentId) return false;
      const answers = yield* Effect.forEach(leaveKeys, (leaveKey) =>
        HttpClientRequest.post(environmentEndpointUrl(address, HARNESS_PUSH_LEAVE_PATH)).pipe(
          HttpClientRequest.bodyJson({ leaveKey }),
          Effect.flatMap(HttpClient.execute),
          Effect.timeout(TIMEOUT),
        ),
      );
      return answers.every(({ status }) => status === 204);
    }).pipe(Effect.orElseSucceed(() => false));
    if (left && address.startsWith("https:")) return true;
  }
  return false;
});
