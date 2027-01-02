// oxlint-disable effecttsgo/node-builtin-import -- a settings file nobody may read
import * as NodeFS from "node:fs";

import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import {
  assertSharedHomeQuery,
  buildAccountEnvironment,
  OwnerRulesMissing,
  SharedHomeViolation,
} from "./sharedHome.ts";
import { emptyHome, homeWithRules, writeOwnerRules } from "./testHome.testkit.ts";

const SHARED_SOURCES = ["user", "project", "local"];
const HOME = homeWithRules();
const atHome = (home: string) => Effect.provideService(HostProcess.HomeDirectory, home);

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
  ).pipe(atHome(HOME)),
);

const LOGIN = "/Users/o/.claude-logins/def/.claude";

it.effect("a login sets its folder, its mark and no token", () =>
  Effect.gen(function* () {
    const base = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/x", CLAUDE_CODE_OAUTH_TOKEN: "old" };
    const env = yield* buildAccountEnvironment({ token: null, base, configDir: LOGIN });
    assert.deepStrictEqual(env, {
      PATH: "/bin",
      CLAUDE_CONFIG_DIR: LOGIN,
      RESOLVER_EXTRA_LOGIN: "1",
    });
    yield* assertSharedHomeQuery({ settingSources: SHARED_SOURCES, env }, LOGIN).pipe(atHome(HOME));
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

describe("the owner's Claude rules", () => {
  const command = (text: string, args?: ReadonlyArray<string>) => ({
    type: "command",
    command: text,
    ...(args === undefined ? {} : { args }),
  });
  const before = (...hooks: ReadonlyArray<object>) => ({
    PreToolUse: [{ matcher: "Bash", hooks }],
  });
  const gate = command("$HOME/.claude/hooks/gate.sh");
  const start = (home: string, linkedHome: string | null = null) =>
    assertSharedHomeQuery(
      {
        settingSources: SHARED_SOURCES,
        env:
          linkedHome === null ? {} : { CLAUDE_CONFIG_DIR: linkedHome, RESOLVER_EXTRA_LOGIN: "1" },
      },
      linkedHome,
    ).pipe(atHome(home));
  const NONE =
    "This computer has none of your Claude rules. Copy them first: scripts/resolver-computer.sh rules.";
  const notComplete = (reason: string) =>
    `This computer's Claude rules are not complete: ${reason}. Copy them again: scripts/resolver-computer.sh rules.`;
  const refused = Effect.fn(function* (home: string, message: string) {
    for (const linkedHome of [null, LOGIN]) {
      const error = yield* Effect.flip(start(home, linkedHome));
      assert.instanceOf(error, OwnerRulesMissing);
      assert.strictEqual(error.message, message);
    }
  });

  it.effect("no settings file: no session", () => refused(emptyHome(), NONE));

  it.effect("a settings file nobody can read: no session", () => {
    const home = homeWithRules();
    // A folder in its place fails the same way for every user, root included.
    NodeFS.rmSync(`${home}/.claude/settings.json`);
    NodeFS.mkdirSync(`${home}/.claude/settings.json`);
    return refused(home, notComplete("settings.json can't be read"));
  });

  it.effect.each([
    {
      name: "broken JSON",
      settings: '{"env": {"KEY": "made-up-secret"}, "hooks": {',
      reason: "settings.json can't be read",
    },
    {
      name: "no hooks at all",
      settings: { env: { KEY: "made-up-secret" } },
      reason: "settings.json names no hooks",
    },
    {
      name: "no hook before a tool",
      settings: { hooks: { Stop: [{ hooks: [gate] }] } },
      reason: "no hook runs before a tool",
    },
    {
      name: "an empty list",
      settings: { hooks: { PreToolUse: [] } },
      reason: "no hook runs before a tool",
    },
    {
      name: "a hook of another folder",
      settings: { hooks: before(command("/opt/hooks/gate.sh --key made-up-secret")) },
      reason: "no hook runs before a tool",
    },
    {
      name: "hooks switched off",
      settings: { disableAllHooks: true, hooks: before(gate) },
      reason: "the hooks are switched off",
    },
  ])("$name: no session", ({ settings, reason }) => {
    const home = emptyHome();
    writeOwnerRules(home, settings);
    return refused(home, notComplete(reason));
  });

  it.effect.each([
    { name: "$HOME", hook: () => command("$HOME/.claude/hooks/gone.sh --quiet") },
    { name: "quoted $HOME", hook: () => command('bash "$HOME/.claude/hooks/gone.sh"') },
    { name: "quotes around $HOME only", hook: () => command('"$HOME"/.claude/hooks/gone.sh') },
    { name: "${HOME}", hook: () => command("${HOME}/.claude/hooks/gone.sh") },
    { name: "~", hook: () => command("python3 ~/.claude/hooks/gone.sh; true") },
    { name: "a full path", hook: (home: string) => command(`${home}/.claude/hooks/gone.sh`) },
    {
      name: "an argument",
      hook: (home: string) => command("python3", [`${home}/.claude/hooks/gone.sh`]),
    },
    {
      name: "the second script of one command",
      hook: () => command("~/.claude/hooks/gate.sh && ~/.claude/hooks/gone.sh"),
    },
  ])("a script named by $name is missing: no session", ({ hook }) => {
    const home = emptyHome();
    // The missing one hangs on another event; the hook before a tool is in order.
    writeOwnerRules(home, { hooks: { ...before(gate), Stop: [{ hooks: [hook(home)] }] } });
    return Effect.gen(function* () {
      yield* refused(home, notComplete("hooks/gone.sh is not there"));
      writeOwnerRules(home, { hooks: { ...before(gate), Stop: [{ hooks: [hook(home)] }] } }, [
        "gate.sh",
        "gone.sh",
      ]);
      yield* start(home);
    });
  });

  it.effect("all there: Main and every other login start", () => {
    const home = emptyHome();
    writeOwnerRules(
      home,
      {
        env: { ANY: "value" },
        hooks: {
          ...before(command("echo hi"), command("python3 ~/.claude/hooks/lib/gate.py")),
          Stop: [{ hooks: [command("$CLAUDE_PROJECT_DIR/.claude/hooks/project.sh")] }],
          Notification: [{ hooks: [{ type: "prompt", prompt: "Say so." }] }],
        },
      },
      [],
    );
    NodeFS.mkdirSync(`${home}/.claude/hooks/lib`);
    NodeFS.writeFileSync(`${home}/.claude/hooks/lib/gate.py`, "");
    return Effect.andThen(start(home), start(home, LOGIN));
  });
});
