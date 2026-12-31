import { HARNESS_PUSH_LEAVE_PATH, HarnessPushLeave } from "@t3tools/contracts/harnessPush";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { HarnessPush } from "./HarnessPush.ts";

const BODY = ByteSize.bytes(16 * 1024);
const answer = (status: number) => Effect.succeed(HttpServerResponse.empty({ status }));

/**
 * A phone ends its own alerts, also once it has removed this computer and its sign-in with it. Its
 * token is the secret: only the phone and the computers it registered with know it. The answer is
 * the same whether it is known, so nobody learns which phones there are.
 */
export const layer = HttpRouter.add(
  "POST",
  HARNESS_PUSH_LEAVE_PATH,
  HttpServerRequest.schemaBodyJson(HarnessPushLeave).pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, BODY),
    Effect.matchEffect({
      onFailure: () => answer(400),
      onSuccess: ({ token }) =>
        Effect.flatMap(HarnessPush, (push) => push.unregister(token)).pipe(
          Effect.andThen(answer(204)),
          Effect.catch((error) =>
            Effect.logWarning("A phone's alerts were not ended", { error }).pipe(
              Effect.andThen(answer(503)),
            ),
          ),
        ),
    }),
  ),
);
