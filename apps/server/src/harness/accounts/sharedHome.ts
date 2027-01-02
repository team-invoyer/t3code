// oxlint-disable effecttsgo/node-builtin-import -- read as the gate reads the same settings, so no caller needs a file service
import * as NodeFS from "node:fs";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { userSettings } from "../gate/projectSettings.ts";

// A custom CLAUDE_CONFIG_DIR makes the Agent SDK skip the owner's user settings, hooks and
// skills. So it is refused, unless it is the folder of an extra login that `ensureLinkedHome`
// just verified: that one links all of them to the shared ~/.claude.
// INVOYER_API_TOKEN reaches sessions as in Claude Code desktop (owner ruling 2026-12-21).
export const SERVER_ONLY_ENV: ReadonlyArray<string> = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "HARNESS_PROOF_TOKEN",
  "HARNESS_CREDENTIALS_SECRET_FILE",
  "CLAUDE_CONFIG_DIR",
];

/** Set in an extra login's session: tells the agent's shell to keep `claude` off every account. */
export const LOGIN_SHELL_MARK = "RESOLVER_EXTRA_LOGIN";

export class SharedHomeViolation extends Schema.TaggedError<SharedHomeViolation>()(
  "SharedHomeViolation",
  { detail: Schema.String },
) {
  override get message(): string {
    return `Shared Claude home violation: ${this.detail}.`;
  }
}

/** The computer lacks the owner's Claude rules, so no session may start on it. */
export class OwnerRulesMissing extends Schema.TaggedError<OwnerRulesMissing>()(
  "OwnerRulesMissing",
  {
    /** What is wrong with them, never what the settings hold; null when there are none at all. */
    reason: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return this.reason === null
      ? "This computer has none of your Claude rules. Copy them first: scripts/resolver-computer.sh rules."
      : `This computer's Claude rules are not complete: ${this.reason}. Copy them again: scripts/resolver-computer.sh rules.`;
  }
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const decodeHookSettings = Schema.decodeUnknownOption(
  Schema.Struct({
    disableAllHooks: Schema.optional(Schema.Unknown),
    hooks: Schema.Record(
      Schema.String,
      Schema.Array(
        Schema.Struct({
          hooks: Schema.Array(
            Schema.Struct({
              command: Schema.optional(Schema.String),
              args: Schema.optional(Schema.Array(Schema.String)),
            }),
          ),
        }),
      ),
    ),
  }),
);

const OWNER_HOOK = /(?:~|\$HOME|\$\{HOME\})["']?\/\.claude\/hooks\/([^\s"'`;|&()<>$\\]+)/gu;

/** What keeps the owner's hooks in `home` from being relied on; null when nothing does. */
export const checkOwnerRules = (home: string): OwnerRulesMissing | null => {
  const missing = (reason: string | null) => new OwnerRulesMissing({ reason });
  if (!NodeFS.existsSync(`${home}/.claude/settings.json`)) return missing(null);
  const json = Option.getOrUndefined(decodeJson(userSettings(home)));
  if (json === undefined) return missing("settings.json can't be read");
  const settings = Option.getOrUndefined(decodeHookSettings(json));
  if (settings === undefined) return missing("settings.json names no hooks");
  const { disableAllHooks = false, hooks } = settings;
  if (disableAllHooks !== false) return missing("the hooks are switched off");
  const scriptsOf = (event: string) =>
    (hooks[event] ?? []).flatMap((entry) =>
      entry.hooks.flatMap(({ command = "", args = [] }) =>
        Array.from(
          [command, ...args].join("\n").replaceAll(`${home}/`, "~/").matchAll(OWNER_HOOK),
          (match) => match[1]!,
        ),
      ),
    );
  if (scriptsOf("PreToolUse").length === 0) return missing("no hook runs before a tool");
  const gone = Object.keys(hooks)
    .flatMap(scriptsOf)
    .find((name) => !NodeFS.existsSync(`${home}/.claude/hooks/${name}`));
  return gone === undefined ? null : missing(`hooks/${gone} is not there`);
};

export const buildAccountEnvironment = Effect.fn("SharedHome.buildAccountEnvironment")(
  function* (input: {
    readonly token: string | null;
    readonly base: Record<string, string | undefined>;
    /** The verified folder of an extra login; null for the shared ~/.claude. */
    readonly configDir: string | null;
  }) {
    if (input.token !== null && input.token.trim() === "") {
      return yield* new SharedHomeViolation({ detail: "account token is blank" });
    }
    if (input.token !== null && input.configDir !== null) {
      return yield* new SharedHomeViolation({ detail: "an extra login carries no token" });
    }
    const env: Record<string, string | undefined> = { ...input.base };
    for (const key of [...SERVER_ONLY_ENV, LOGIN_SHELL_MARK]) delete env[key];
    if (input.token === null) delete env.CLAUDE_CODE_OAUTH_TOKEN;
    else env.CLAUDE_CODE_OAUTH_TOKEN = input.token;
    if (input.configDir !== null) {
      env.CLAUDE_CONFIG_DIR = input.configDir;
      env[LOGIN_SHELL_MARK] = "1";
    }
    return env;
  },
);

export const assertSharedHomeQuery = Effect.fn("SharedHome.assertSharedHomeQuery")(function* (
  options: {
    readonly settingSources?: ReadonlyArray<string>;
    readonly env?: Record<string, string | undefined>;
  },
  /** The verified folder of the login the session runs on; null for the shared ~/.claude. */
  linkedHome: string | null,
) {
  if (!options.settingSources?.includes("user")) {
    return yield* new SharedHomeViolation({ detail: 'settingSources lacks "user"' });
  }
  // Without an explicit env the SDK hands the agent the server's own process.env.
  if (options.env === undefined) {
    return yield* new SharedHomeViolation({ detail: "query has no explicit agent env" });
  }
  const env = options.env;
  if (
    linkedHome !== null &&
    (env.CLAUDE_CONFIG_DIR !== linkedHome || env[LOGIN_SHELL_MARK] === undefined)
  ) {
    return yield* new SharedHomeViolation({ detail: "agent env lacks the login's own folder" });
  }
  const leaked = SERVER_ONLY_ENV.filter(
    (key) => env[key] !== undefined && !(key === "CLAUDE_CONFIG_DIR" && linkedHome !== null),
  );
  if (leaked.length > 0) {
    return yield* new SharedHomeViolation({
      detail: `agent env carries server-only keys ${leaked.join(", ")}`,
    });
  }
  // Checked for every login: an extra one links these files from the same shared home.
  const missing = checkOwnerRules(yield* HostProcess.HomeDirectory);
  if (missing !== null) return yield* missing;
});
