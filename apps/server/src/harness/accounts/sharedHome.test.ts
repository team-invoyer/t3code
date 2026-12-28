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
        // A server started from an extra login's shell must not mark its own sessions.
        RESOLVER_EXTRA_LOGIN: "1",
      },
      configDir: null,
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
      configDir: null,
    });
    assert.deepStrictEqual(env, {});
  }),
);

it.effect("rejects a blank token", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      buildAccountEnvironment({ token: "  ", base: {}, configDir: null }),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses missing user source", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      assertSharedHomeQuery({ settingSources: ["project", "local"], env: {} }, null),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses a config dir in the final env", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      assertSharedHomeQuery(
        { settingSources: SHARED_SOURCES, env: { CLAUDE_CONFIG_DIR: "/x" } },
        null,
      ),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses a leaked secret", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      assertSharedHomeQuery(
        { settingSources: SHARED_SOURCES, env: { ANTHROPIC_API_KEY: "k" } },
        null,
      ),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard refuses a query without an explicit env", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      assertSharedHomeQuery({ settingSources: SHARED_SOURCES }, null),
    );
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

it.effect("guard accepts the shared home", () =>
  assertSharedHomeQuery(
    { settingSources: SHARED_SOURCES, env: { CLAUDE_CODE_OAUTH_TOKEN: "a" } },
    null,
  ),
);

const LOGIN = "/Users/o/.claude-logins/brc/.claude";

it.effect("a login sets its folder, its mark and no token", () =>
  Effect.gen(function* () {
    const base = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/x", CLAUDE_CODE_OAUTH_TOKEN: "old" };
    const env = yield* buildAccountEnvironment({ token: null, base, configDir: LOGIN });
    assert.deepStrictEqual(env, {
      PATH: "/bin",
      CLAUDE_CONFIG_DIR: LOGIN,
      RESOLVER_EXTRA_LOGIN: "1",
    });
    yield* assertSharedHomeQuery({ settingSources: SHARED_SOURCES, env }, LOGIN);
    // A token would take the session to another account than the folder's.
    const both = yield* Effect.flip(
      buildAccountEnvironment({ token: "tok-a", base, configDir: LOGIN }),
    );
    assert.instanceOf(both, SharedHomeViolation);
  }),
);

it.effect("guard refuses a config dir other than the verified one", () =>
  Effect.gen(function* () {
    for (const env of [
      { CLAUDE_CONFIG_DIR: "/Users/o/.claude-logins/other/.claude", RESOLVER_EXTRA_LOGIN: "1" },
      // Without its folder the session would run on Main, without its mark an agent's `claude` would.
      { RESOLVER_EXTRA_LOGIN: "1" },
      { CLAUDE_CONFIG_DIR: LOGIN },
    ]) {
      const error = yield* Effect.flip(
        assertSharedHomeQuery({ settingSources: SHARED_SOURCES, env }, LOGIN),
      );
      assert.instanceOf(error, SharedHomeViolation, JSON.stringify(env));
    }
  }),
);
