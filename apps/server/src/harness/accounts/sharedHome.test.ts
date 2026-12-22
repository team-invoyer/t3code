import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  assertSharedHomeQuery,
  buildAccountEnvironment,
  SharedHomeViolation,
} from "./sharedHome.ts";

const SHARED_SOURCES = ["user", "project", "local"];

it.effect("strips server-only secrets and sets the token", () =>
  Effect.gen(function* () {
    const env = yield* buildAccountEnvironment({
      token: "tok-a",
      base: {
        PATH: "/bin",
        CLAUDE_CONFIG_DIR: "/x",
        ANTHROPIC_API_KEY: "k",
        ANTHROPIC_AUTH_TOKEN: "t",
        INVOYER_API_TOKEN: "i",
      },
    });
    assert.deepStrictEqual(env, {
      PATH: "/bin",
      INVOYER_API_TOKEN: "i",
      CLAUDE_CODE_OAUTH_TOKEN: "tok-a",
    });
  }),
);

it.effect("signed-in account carries no token", () =>
  Effect.gen(function* () {
    const env = yield* buildAccountEnvironment({
      token: null,
      base: { CLAUDE_CODE_OAUTH_TOKEN: "old" },
    });
    assert.deepStrictEqual(env, {});
  }),
);

it.effect("rejects a blank token", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(buildAccountEnvironment({ token: "  ", base: {} }));
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses missing user source", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      assertSharedHomeQuery({ settingSources: ["project", "local"], env: {} }),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses a config dir in the final env", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      assertSharedHomeQuery({ settingSources: SHARED_SOURCES, env: { CLAUDE_CONFIG_DIR: "/x" } }),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses a leaked secret", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      assertSharedHomeQuery({ settingSources: SHARED_SOURCES, env: { ANTHROPIC_API_KEY: "k" } }),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses a query without an explicit env", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(assertSharedHomeQuery({ settingSources: SHARED_SOURCES }));
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard accepts the shared home", () =>
  assertSharedHomeQuery({
    settingSources: SHARED_SOURCES,
    env: { CLAUDE_CODE_OAUTH_TOKEN: "a" },
  }),
);
