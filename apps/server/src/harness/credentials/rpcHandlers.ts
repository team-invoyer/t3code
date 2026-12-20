import { CREDENTIALS_WS_METHODS, CredentialsRpcs } from "@t3tools/contracts/credentialVault";
import * as Effect from "effect/Effect";

import { CredentialsService } from "./CredentialsService.ts";

export const credentialsRpcHandlers = CredentialsRpcs.toLayer(
  Effect.gen(function* () {
    const credentials = yield* CredentialsService;
    return CredentialsRpcs.of({
      [CREDENTIALS_WS_METHODS.credentialsStatus]: () => credentials.status(),
      [CREDENTIALS_WS_METHODS.credentialsLock]: () => credentials.lock(),
    });
  }),
);
