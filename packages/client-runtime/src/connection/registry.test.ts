import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { ClientStoryState } from "../../testkit/story/Runner.ts";
import * as Story from "../../testkit/story/Story.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
} from "./catalog.ts";
import { BearerConnectionTarget } from "./model.ts";

const DESK = EnvironmentId.make("environment-desk");
const at = (connectionId: string, httpBaseUrl: string) => {
  const about = { connectionId, environmentId: DESK, label: "Desk" };
  return new BearerConnectionRegistration({
    target: new BearerConnectionTarget(about),
    profile: new BearerConnectionProfile({
      ...about,
      httpBaseUrl,
      wsBaseUrl: httpBaseUrl.replace(/^http/u, "ws"),
    }),
    credential: new BearerConnectionCredential({ token: "token" }),
  });
};

const isConfirmed = ({ registry }: ClientStoryState) =>
  SubscriptionRef.get(registry().entries).pipe(
    Effect.map((entries) => entries.get(DESK)?.confirmed === true),
  );

it.live("asks again whose a computer is once its id is reached at another address", () =>
  Story.make({ name: "confirmed-computer" })(
    Story.do("the word goes with the address, also after a restart", (state) =>
      Effect.gen(function* () {
        const { registry, restart } = state;
        yield* registry().register(at("lan", "http://192.168.1.10:3773/"));
        yield* registry().confirm(DESK);
        yield* registry().register(at("lan", "http://192.168.1.10:4000/"));
        expect(yield* isConfirmed(state), "a new port").toBe(true);

        yield* registry().register(at("other", "http://192.168.1.20:3773/"));
        expect(yield* isConfirmed(state), "another address").toBe(false);
        yield* restart();
        expect(yield* isConfirmed(state), "another address, after a restart").toBe(false);

        yield* registry().confirm(DESK);
        yield* registry().removeRoute(DESK, "other");
        yield* restart();
        expect(yield* isConfirmed(state), "one address less").toBe(true);
      }),
    ),
  ),
);
