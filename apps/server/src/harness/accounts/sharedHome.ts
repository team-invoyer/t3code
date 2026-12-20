import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// A custom CLAUDE_CONFIG_DIR makes the Agent SDK skip the owner's user settings,
// hooks and skills, so every Harness account runs on the shared default ~/.claude.
// INVOYER_API_TOKEN reaches sessions as in Claude Code desktop (owner ruling 2026-12-21).
export const SERVER_ONLY_ENV: ReadonlyArray<string> = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "HARNESS_PROOF_TOKEN",
  "HARNESS_CREDENTIALS_SECRET_FILE",
  "CLAUDE_CONFIG_DIR",
];

export class SharedHomeViolation extends Schema.TaggedError<SharedHomeViolation>()(
  "SharedHomeViolation",
  { detail: Schema.String },
) {
  override get message(): string {
    return `Shared Claude home violation: ${this.detail}.`;
  }
}

export const buildAccountEnvironment = Effect.fn("SharedHome.buildAccountEnvironment")(
  function* (input: {
    readonly token: string | null;
    readonly base: Record<string, string | undefined>;
  }) {
    if (input.token !== null && input.token.trim() === "") {
      return yield* new SharedHomeViolation({ detail: "account token is blank" });
    }
    const env: Record<string, string | undefined> = { ...input.base };
    for (const key of SERVER_ONLY_ENV) delete env[key];
    if (input.token === null) delete env.CLAUDE_CODE_OAUTH_TOKEN;
    else env.CLAUDE_CODE_OAUTH_TOKEN = input.token;
    return env;
  },
);

export const assertSharedHomeQuery = Effect.fn("SharedHome.assertSharedHomeQuery")(
  function* (options: {
    readonly settingSources?: ReadonlyArray<string>;
    readonly env?: Record<string, string | undefined>;
  }) {
    if (!options.settingSources?.includes("user")) {
      return yield* new SharedHomeViolation({ detail: 'settingSources lacks "user"' });
    }
    // Without an explicit env the SDK hands the agent the server's own process.env.
    if (options.env === undefined) {
      return yield* new SharedHomeViolation({ detail: "query has no explicit agent env" });
    }
    const env = options.env;
    const leaked = SERVER_ONLY_ENV.filter((key) => env[key] !== undefined);
    if (leaked.length > 0) {
      return yield* new SharedHomeViolation({
        detail: `agent env carries server-only keys ${leaked.join(", ")}`,
      });
    }
  },
);
