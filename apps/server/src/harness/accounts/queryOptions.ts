import type { Options } from "@anthropic-ai/claude-agent-sdk";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { PreviewToolkit } from "../../mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../../mcp/toolkits/previewControls/tools.ts";
import { assertSharedHomeQuery, buildAccountEnvironment, SERVER_ONLY_ENV } from "./sharedHome.ts";

// The launch rules of Harness `crates/ic-core/src/session.rs`, applied to the SDK's query options.

/** What every Harness session is told on top of the owner's own instructions. */
export const SESSION_RULES =
  "This session runs inside the Harness app. Work in this folder, on a git branch of this repository. " +
  "Never create a git worktree, a clone or a copy of the project to work in: the app refuses it. " +
  "If the folder holds changes that are not yours, stop and ask the owner. " +
  "Read your task with the get_ticket tool and report its stage, flowchart and handoff with update_ticket after every step of shipping " +
  "(pushed, pull request opened, merged, deployed), so the app shows where the change stands; the Invoyer API token is not available to you.";

const DISALLOWED_TOOLS: ReadonlyArray<string> = ["EnterWorktree", "ExitWorktree"];
/** A main session smoke-tests in the owner's real Chrome only: no Playwright, no T3 browser panel. */
// The SDK reads both server-level forms as "every tool of that server" (sdk.d.ts, AgentDefinition.disallowedTools).
export const MAIN_SESSION_DISALLOWED_TOOLS: ReadonlyArray<string> = [
  "mcp__playwright",
  "mcp__playwright__*",
  ...[...Object.keys(PreviewToolkit.tools), ...Object.keys(PreviewControlsToolkit.tools)].map(
    (name) => `mcp__t3-code__${name}`,
  ),
];

/** The native host's secret and the credentials socket: no agent command reads them. */
const nativeHostFolders = (home: string) => [
  `${home}/Library/Application Support/Harness/native-host`,
  `${home}/.harness/run`,
];

const SHELL_FILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin"] as const;
const unsetLine = `unset ${SERVER_ONLY_ENV.join(" ")}\n`;

export interface AgentShell {
  /** ZDOTDIR for the agent's zsh: each file reads the owner's own, then drops server-only keys. */
  readonly zdotdir: string;
  /** CLAUDE_ENV_FILE: the CLI sources it before each Bash command of the agent. */
  readonly envFile: string;
}

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** Writes the agent shell profile under `dir`. `home` is the owner's ZDOTDIR or HOME. */
export const writeAgentShell = Effect.fn("HarnessAccounts.writeAgentShell")(function* (input: {
  readonly home: string;
  readonly dir: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const zdotdir = path.join(input.dir, "zsh");
  yield* fileSystem.makeDirectory(zdotdir, { recursive: true });
  for (const name of SHELL_FILES) {
    const own = shellQuote(path.join(input.home, name));
    yield* fileSystem.writeFileString(
      path.join(zdotdir, name),
      `[ -r ${own} ] && . ${own}\n${unsetLine}`,
    );
  }
  const envFile = path.join(input.dir, "session-env.sh");
  yield* fileSystem.writeFileString(envFile, unsetLine);
  return { zdotdir, envFile } satisfies AgentShell;
});

export type HarnessQueryFields = Pick<
  Options,
  | "env"
  | "settingSources"
  | "allowDangerouslySkipPermissions"
  | "extraArgs"
  | "systemPrompt"
  | "disallowedTools"
  | "sandbox"
> & { readonly permissionMode: NonNullable<Options["permissionMode"]> };

const appendRules = (systemPrompt: Options["systemPrompt"]): Options["systemPrompt"] => {
  if (systemPrompt === undefined) {
    return { type: "preset", preset: "claude_code", append: SESSION_RULES };
  }
  if (typeof systemPrompt === "string") return `${systemPrompt}\n\n${SESSION_RULES}`;
  if (Array.isArray(systemPrompt)) return [...systemPrompt, SESSION_RULES];
  if (systemPrompt.type === "custom") {
    const prompt = Array.isArray(systemPrompt.prompt) ? systemPrompt.prompt : [systemPrompt.prompt];
    return { ...systemPrompt, prompt: [...prompt, SESSION_RULES] };
  }
  return {
    ...systemPrompt,
    append:
      systemPrompt.append === undefined || systemPrompt.append.length === 0
        ? SESSION_RULES
        : `${systemPrompt.append}\n\n${SESSION_RULES}`,
  };
};

/**
 * Turns T3's query options into a Harness session on the shared ~/.claude: the account's env,
 * the owner's user settings, bypass mode (the gate decides), Chrome only for a ticket's main
 * session, the session rules and no worktree tools. Fails when the result would run without
 * the owner's hooks or carry a server-only secret.
 */
export const harnessQueryOptions = Effect.fn("HarnessAccounts.harnessQueryOptions")(function* <
  O extends HarnessQueryFields,
>(
  base: O,
  input: {
    readonly token: string | null;
    /** A ticket's main session: smoke runs there use the owner's real Chrome only. */
    readonly mainSession: boolean;
    /** Chrome runs: a main session the owner attends; never a unit or a night run. */
    readonly chrome: boolean;
    readonly shell: AgentShell;
    /** Used when T3 set no env: the SDK would hand the agent the server's own process.env. */
    readonly hostEnvironment: Record<string, string | undefined>;
  },
) {
  const env = yield* buildAccountEnvironment({
    token: input.token,
    base: { ...(base.env ?? input.hostEnvironment) },
  });
  // Units and night runs never start Chrome, whatever T3 inferred for the machine.
  if (!input.chrome) delete env.CLAUDE_CODE_ENABLE_CFC;
  env.ZDOTDIR = input.shell.zdotdir;
  env.CLAUDE_ENV_FILE = input.shell.envFile;
  const home = yield* HostProcess.HomeDirectory;
  const { chrome: _chrome, "no-chrome": _noChrome, ...extraArgs } = base.extraArgs ?? {};
  const options: O & { readonly env: Record<string, string | undefined> } = {
    ...base,
    env,
    settingSources: ["user", "project", "local"],
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    extraArgs: { ...extraArgs, [input.chrome ? "chrome" : "no-chrome"]: null },
    systemPrompt: appendRules(base.systemPrompt),
    sandbox: {
      ...base.sandbox,
      filesystem: {
        ...base.sandbox?.filesystem,
        denyRead: [
          ...new Set([...(base.sandbox?.filesystem?.denyRead ?? []), ...nativeHostFolders(home)]),
        ],
        // No agent command may replace the server's socket there with its own.
        denyWrite: [
          ...new Set([...(base.sandbox?.filesystem?.denyWrite ?? []), `${home}/.harness/run`]),
        ],
      },
    },
    disallowedTools: [
      ...new Set([
        ...(base.disallowedTools ?? []),
        ...DISALLOWED_TOOLS,
        ...(input.mainSession ? MAIN_SESSION_DISALLOWED_TOOLS : []),
      ]),
    ],
  };
  yield* assertSharedHomeQuery(options);
  return options;
});
