import type { HookCallbackMatcher, McpServerConfig, Options } from "@anthropic-ai/claude-agent-sdk";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { CCD_MCP_HTTP_PATH, CCD_MCP_SERVERS, CCD_TOOL_NAMES } from "@t3tools/contracts/harnessCcd";

import { PreviewToolkit } from "../../mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../../mcp/toolkits/previewControls/tools.ts";
import { headAt } from "../gate/gitPush.ts";
import { MARKS_FOLDER } from "../gate/outside.ts";
import type { CopyGitData } from "../repositories/gitData.ts";
import type { TicketFolder } from "../units/HarnessEngine.ts";
import {
  assertSharedHomeQuery,
  buildAccountEnvironment,
  LOGIN_SHELL_MARK,
  SERVER_ONLY_ENV,
} from "./sharedHome.ts";

// The launch rules of Harness `crates/ic-core/src/session.rs`, applied to the SDK's query options.

export const T3_MCP_SERVER = "t3-code";

const WORK_IN_REPOSITORY = "Work in this folder, on a git branch of this repository.";

const sessionRules = (subSession: boolean) =>
  `This session runs inside the Resolver app. ${WORK_IN_REPOSITORY} ` +
  "Never create a git worktree, a clone or a copy of the project yourself: the app refuses it. " +
  "A sub-session in its own worktree comes only from mcp__ccd_session__start_session. " +
  `If the folder holds changes that are not yours, ${subSession ? "leave them and say so in your final message" : "stop and ask the owner"}. ` +
  "Read your task with the get_ticket tool and report its stage, flowchart and handoff with update_ticket after every step of shipping " +
  "(pushed, pull request opened, merged, deployed), so the app shows where the change stands. " +
  `${subSession ? "" : "PushNotification is mcp__ccd_session__PushNotification here; "}SendMessage is not provided: sub-sessions report through their final message, which reaches the coordinator as a completion note; the coordinator messages them with mcp__ccd_session_mgmt__send_message. ` +
  "Send the whole plan with mcp__ccd_turn__update_plan, not TaskCreate or TodoWrite, in the same message as the first tool call of every request that edits files or runs more than one command, and advance it with the next call as each step finishes. " +
  'In everything the owner reads (messages, questions, buttons, plans, titles, tickets) write "test", never "smoke"; the tokens of the sign-off rules stay exactly as the rules say.';

/** What every Harness session is told on top of the owner's own instructions. */
export const SESSION_RULES = sessionRules(false);

export const BACKGROUND_TESTS =
  "Test web pages in the background with headless Playwright; use the owner's Chrome only for what needs their sign-in.";

/** The app's notes, which the owner reads in the chat, only say what to do; this says how. */
export const REGISTER_DEPLOY =
  'When a note of the app says to register something as deployed, run `python3 ~/.claude/hooks/smoke_gate.py deployed --note "..."` with the note it gives, as a command of its own.';

/** The owner's script prints the second question only while the pull request is still open. */
const MERGED_BY_ANSWER =
  "The owner's answer about a test merges its pull request, and a note of the app says so: never merge it yourself. A risky test, and one with commands for the live system, is merged by the answer to the second question; after the first OK nothing is merged, so ask the second one then.";

/** A sub-session ends with its report, which the coordinator reads; only the owner reads the card. */
const MAIN_SESSION_RULES =
  `${SESSION_RULES} ${BACKGROUND_TESTS} ${MERGED_BY_ANSWER} ${REGISTER_DEPLOY} End every turn that did work or needs the owner with mcp__ccd_turn__wrap_up. ` +
  "Work of its own that you noticed on the way you suggest with mcp__ccd_session__start_session and initiation own_initiative, at most three: never what the ticket already asks for, never a one-line fix.";

/** What a sub-session gets when it wants to ask the owner, who works in the ticket's chat only. */
export const PARK_IT =
  'A sub-session does not ask the owner. Park it: finish the rest, and list it in your final message under the line "Parked:", one list item for each, with what, why, the options and your recommendation.';
const SUB_SESSION_RULES = `${sessionRules(true)} ${PARK_IT}`;

/** Where a chat in a ticket folder works, in place of `WORK_IN_REPOSITORY`. */
const ticketFolderRule = (
  { projectFolder, repositories, ownCopies }: TicketFolder,
  input: { readonly mainSession: boolean; readonly branch: string | null },
) => {
  if (ownCopies.length > 0) {
    const on = input.branch === null ? "" : `, on the branch ${input.branch}`;
    const copies = ownCopies.map((name) => `Your copy of ${name} is ./${name}${on}.`);
    return (
      `${copies.join(" ")} Work only there; run git there, not in this folder. ` +
      "If vendor or node_modules is missing there or does not fit its lock file, install it there; if .env is missing, say so in your final report."
    );
  }
  const project =
    `This project has several repositories: ${repositories.join(", ")}. ` +
    `Their main folders are ${projectFolder}/<name>; read them, never change them. ` +
    "This folder is the ticket's own.";
  return input.mainSession
    ? `${project} To work in a repository, call mcp__${T3_MCP_SERVER}__add_repository first: it puts the ticket's copy at ./<name>, on the ticket's branch. ` +
        "A sub-session works on one of these copies: name it with cwd. " +
        "Push with git -C <copy> push origin <branch>, one copy per command. " +
        "If a copy is missing or lacks .env or vendor, call add_repository for it again."
    : project;
};

/** Where Claude keeps its notes of a folder, by the CLI's own naming. */
const notesFolder = (home: string, folder: string) =>
  `${home}/.claude/projects/${folder.replace(/[^a-zA-Z0-9]/gu, "-")}/memory`;

const DISALLOWED_TOOLS: ReadonlyArray<string> = [
  "EnterWorktree",
  "ExitWorktree",
  // A worktree only through start_session, which the units board tracks.
  "mcp__t3-code__t3_worktree_handoff",
  // Merging may deploy production: only the owner's Merge click merges.
  "mcp__t3-code__pull_request_merge",
  // These pass no hook, so the server refuses them: git and gh do the same and are judged.
  ...["pull_request_create", "pull_request_update", "ci_rerun"].map(
    (name) => `mcp__${T3_MCP_SERVER}__${name}`,
  ),
];
/** Owner ruling 2026-12-23: a main session does not test in the app's own browser panel. */
export const MAIN_SESSION_DISALLOWED_TOOLS: ReadonlyArray<string> = [
  ...Object.keys(PreviewToolkit.tools),
  ...Object.keys(PreviewControlsToolkit.tools),
].map((name) => `mcp__t3-code__${name}`);

/** Whatever asks or alerts the owner: only the ticket's chat does (owner, 2026-12-29). */
const SUB_SESSION_DISALLOWED_TOOLS: ReadonlyArray<string> = [
  "AskUserQuestion",
  CCD_TOOL_NAMES.wrapUp,
  "mcp__ccd_session__PushNotification",
  ...[
    "notify_user",
    "harness_credentials_fill",
    "request_secret",
    "t3_environment_link",
    "t3_thread_handoff",
    "t3_feedback",
  ].map((name) => `mcp__${T3_MCP_SERVER}__${name}`),
];
/** Another session would ask in a live step's chat, which nobody reads. */
const LIVE_STEP_DISALLOWED_TOOLS: ReadonlyArray<string> = [
  "mcp__ccd_session__start_session",
  ...["delegate_task", "create_threads", "t3_thread_launch", "schedule_task"].map(
    (name) => `mcp__${T3_MCP_SERVER}__${name}`,
  ),
];
/** The owner's own hooks read there what a live step may put live. */
const LIVE_STEP_FILE = "HARNESS_LIVE_STEP";
const BACKGROUND_WAIT = `mcp__${T3_MCP_SERVER}__t3_background_wait`;

/** Says what to do instead. Of the background waits, only one for the owner's step is refused. */
export const parksForOwner: HookCallbackMatcher = {
  matcher: [...SUB_SESSION_DISALLOWED_TOOLS, BACKGROUND_WAIT].join("|"),
  hooks: [
    async (input) => {
      if (input.hook_event_name !== "PreToolUse") return {};
      const { needsUserAction } = input.tool_input as { readonly needsUserAction?: unknown };
      if (input.tool_name === BACKGROUND_WAIT && needsUserAction !== true) return {};
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: PARK_IT,
        },
      };
    },
  ],
};

/** The server's socket and the key that signs phone alerts: no agent command replaces them. */
const serverFolders = (home: string) => [`${home}/.harness/run`, `${home}/.harness/keys`];
/** Those and the native host's secret: no agent command reads them. */
const secretFolders = (home: string) => [
  `${home}/Library/Application Support/Harness/native-host`,
  ...serverFolders(home),
];

const loginFolders = (home: string) => `${home}/.claude-logins`;
/** Who a login is signed in as, its sign-in when the Keychain refused it, and copies of both. */
const LOGIN_SECRETS = [".credentials.json", ".claude.json*", "backups"] as const;

/**
 * Keeps every session's tools off what is a login's own in its folder; deny rules hold in bypass
 * mode too. Not the whole folder: the rest are links every chat can reach anyway, and the CLI
 * keeps a login's memory and tool results below it. `Edit` covers Write; `//` starts a full path.
 */
const loginFileRules = (home: string): ReadonlyArray<string> => {
  const own = `/${loginFolders(home)}/*/.claude`;
  const secrets = LOGIN_SECRETS.map((name) => (name === "backups" ? "backups/**" : name));
  return [
    ...secrets.flatMap((name) => [`Read(${own}/${name})`, `Edit(${own}/${name})`]),
    `Edit(${own}/chrome/**)`,
    `Edit(${own}/CLAUDE.md)`,
  ];
};

const SHELL_FILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin"] as const;
/**
 * One profile serves every account. Without its own folder an extra login's `claude` would fall
 * back to Main, so there it gets one that cannot exist: "Not logged in", and no account is used.
 */
const dropLines =
  `unset ${SERVER_ONLY_ENV.join(" ")}\n` +
  `if [ -n "$${LOGIN_SHELL_MARK}" ]; then export CLAUDE_CONFIG_DIR=/var/empty/resolver-extra-login; fi\n`;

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
      `[ -r ${own} ] && . ${own}\n${dropLines}`,
    );
  }
  const envFile = path.join(input.dir, "session-env.sh");
  yield* fileSystem.writeFileString(envFile, dropLines);
  return { zdotdir, envFile } satisfies AgentShell;
});

/** What the owner's scripts, which run outside the sandbox, keep in a repository's git folder. */
const marksIn = (common: string) => `${common}/${MARKS_FOLDER}`;

/**
 * What no chat writes in a repository's git folder: each would run code outside the sandbox,
 * whatever else the owner's settings let it write. Git's settings and hooks, and the file that tells
 * git where those are. The marks say what was tested and reviewed.
 */
const neverIn = (common: string) => [
  `${common}/config`,
  `${common}/config.worktree`,
  `${common}/commondir`,
  `${common}/hooks`,
  marksIn(common),
];

/**
 * What git writes in a main repository for its copies. The whole `.git` with exceptions can't be
 * given: refusing the other copies' folders in it would refuse the chat's own copy too.
 */
const GIT_WRITES = [
  "objects",
  "refs",
  "logs",
  "packed-refs",
  "packed-refs.lock",
  "packed-refs.new",
] as const;

/**
 * Lets sandboxed commands commit and merge in these copies. Claude Code gives a chat that works in
 * a git worktree the same by itself, but a ticket folder is none.
 */
export const withGitData = (
  sandbox: Options["sandbox"],
  gitData: ReadonlyArray<CopyGitData>,
): NonNullable<Options["sandbox"]> => {
  const { allowWrite = [], denyWrite = [] } = sandbox?.filesystem ?? {};
  const writes = gitData.flatMap(({ common, worktree }) => [
    ...GIT_WRITES.map((name) => `${common}/${name}`),
    worktree,
  ]);
  // The copy's own two of these, and its `.git`, which names the folder they are in.
  const never = gitData.flatMap(({ common, worktree, copy }) => [
    ...neverIn(common),
    `${worktree}/config.worktree`,
    `${worktree}/commondir`,
    `${copy}/.git`,
  ]);
  return {
    ...sandbox,
    filesystem: {
      ...sandbox?.filesystem,
      allowWrite: [...new Set([...allowWrite, ...writes])],
      denyWrite: [...new Set([...denyWrite, ...never])],
    },
  };
};

/** What a session on an extra login needs; Main and token accounts have none. */
export interface LoginLaunch {
  /** Its Claude folder, verified for this start. */
  readonly configDir: string;
  readonly label: string;
  readonly email: string;
  /** The owner's own servers, which the login's folder does not have. */
  readonly mcpServers: Record<string, McpServerConfig>;
}

const chromeRules = (label: string, email: string) =>
  ` Chrome for this chat is the window signed in as ${email}. ` +
  "If the Chrome tools say the extension is not connected, tell the owner exactly: " +
  `"Chrome for ${label} is not connected. Open the ${label} Chrome window and sign the Claude extension in as ${email}." ` +
  "Do not try another browser for it.";
const NO_CLAUDE_COMMAND = " The `claude` command does not work in this chat's shell.";

export type HarnessQueryFields = Pick<
  Options,
  | "env"
  | "settingSources"
  | "allowDangerouslySkipPermissions"
  | "extraArgs"
  | "systemPrompt"
  | "disallowedTools"
  | "sandbox"
  | "mcpServers"
  | "allowedTools"
  | "hooks"
  | "settings"
  | "cwd"
> & { readonly permissionMode: NonNullable<Options["permissionMode"]> };

/**
 * Adds the rules, rendered anew for every request. Claude Code otherwise records a chat's first
 * prompt and sends that one for good: a chat that is open during an update would never learn new
 * rules, and one that moves to another login would keep the old login's Chrome.
 */
const appendRules = (
  systemPrompt: Options["systemPrompt"],
  rules: string,
): Options["systemPrompt"] => {
  const now = { snapshot: false } as const;
  if (systemPrompt === undefined) {
    return { type: "preset", preset: "claude_code", append: rules, ...now };
  }
  if (typeof systemPrompt === "string" || Array.isArray(systemPrompt)) {
    return { type: "custom", prompt: [systemPrompt, rules].flat(), ...now };
  }
  if (systemPrompt.type === "custom") {
    return { ...systemPrompt, prompt: [systemPrompt.prompt, rules].flat(), ...now };
  }
  return {
    ...systemPrompt,
    append:
      systemPrompt.append === undefined || systemPrompt.append.length === 0
        ? rules
        : `${systemPrompt.append}\n\n${rules}`,
    ...now,
  };
};

/** T3's own MCP server's address and sign-in, also at each `ccd_*` endpoint. */
const withCcdMcpServers = (servers: Options["mcpServers"]): Options["mcpServers"] => {
  const t3 = servers?.[T3_MCP_SERVER];
  if (servers === undefined || t3 === undefined || t3.type !== "http") return servers;
  const url = new URL(t3.url);
  // After the user's servers, so a server of theirs under one of these names cannot take its place.
  return {
    ...servers,
    ...Object.fromEntries(
      CCD_MCP_SERVERS.map((name) => {
        url.pathname = `${CCD_MCP_HTTP_PATH}/${name}`;
        // The rules name both its tools for every turn, so they must not wait behind tool search.
        const alwaysLoad = name === "ccd_turn" ? { alwaysLoad: true } : {};
        return [name, { ...t3, url: url.toString(), ...alwaysLoad }];
      }),
    ),
  };
};

/**
 * Turns T3's query options into a Harness session: the account's env, the owner's user settings,
 * bypass mode (the gate decides), Chrome only for a ticket's main session, and the session rules.
 * Fails when the result would run without the owner's hooks or carry a server-only secret.
 */
export const harnessQueryOptions = Effect.fn("HarnessAccounts.harnessQueryOptions")(function* <
  O extends HarnessQueryFields,
>(
  base: O,
  input: {
    readonly token: string | null;
    /** A ticket's main session, which tests in the background and may use the owner's Chrome. */
    readonly mainSession: boolean;
    /** Another chat started it and reads its report. */
    readonly subSession?: boolean;
    /** Chrome runs: a main session the owner attends; never a unit or a night run. */
    readonly chrome: boolean;
    readonly shell: AgentShell;
    /** Used when T3 set no env: the SDK would hand the agent the server's own process.env. */
    readonly hostEnvironment: Record<string, string | undefined>;
    /** Required, so that a forgotten login never means Main. */
    readonly login: LoginLaunch | null;
    /** Who Main is signed in as, for a chat on Main while logins have a Chrome of their own. */
    readonly mainEmail?: string | null;
    /** The ticket folder the chat works in, in a project with several repositories. */
    readonly ticketFolder?: TicketFolder | null;
    /** The `.git` of each main repository in the folder, when that is the project's own. */
    readonly mainRepositories?: ReadonlyArray<string>;
    /** The chat's own branch, named with its copy. */
    readonly branch?: string | null;
    /** The chat of a live step, and the file that says what it may put live. */
    readonly liveStep?: { readonly file: string | null } | null;
  },
) {
  const { login, ticketFolder = null, mainRepositories = [], branch = null } = input;
  const env = yield* buildAccountEnvironment({
    token: input.token,
    base: { ...(base.env ?? input.hostEnvironment) },
    configDir: login?.configDir ?? null,
  });
  // Units and night runs never start Chrome, whatever T3 inferred for the machine.
  if (!input.chrome) delete env.CLAUDE_CODE_ENABLE_CFC;
  env.ZDOTDIR = input.shell.zdotdir;
  env.CLAUDE_ENV_FILE = input.shell.envFile;
  delete env[LIVE_STEP_FILE];
  if (input.liveStep?.file != null) env[LIVE_STEP_FILE] = input.liveStep.file;
  const home = yield* HostProcess.HomeDirectory;
  const { chrome: _chrome, "no-chrome": _noChrome, ...extraArgs } = base.extraArgs ?? {};
  // The owner's servers first, so none of them takes the place of one of the app's.
  const mcpServers = login === null ? base.mcpServers : { ...login.mcpServers, ...base.mcpServers };
  // Its own copies each have this in `withGitData`.
  const repository =
    ticketFolder === null && base.cwd !== undefined ? headAt(base.cwd)?.repository : undefined;
  const oneRepository = input.mainSession
    ? MAIN_SESSION_RULES
    : input.subSession
      ? SUB_SESSION_RULES
      : SESSION_RULES;
  const rules =
    ticketFolder === null
      ? oneRepository
      : oneRepository.replace(WORK_IN_REPOSITORY, () =>
          ticketFolderRule(ticketFolder, { mainSession: input.mainSession, branch }),
        );
  const chromeRule = !input.chrome
    ? ""
    : login !== null
      ? chromeRules(login.label, login.email) + NO_CLAUDE_COMMAND
      : input.mainEmail
        ? chromeRules("Main", input.mainEmail)
        : "";
  const options: O & { readonly env: Record<string, string | undefined> } = {
    ...base,
    env,
    settingSources: ["user", "project", "local"],
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    extraArgs: { ...extraArgs, [input.chrome ? "chrome" : "no-chrome"]: null },
    systemPrompt: appendRules(base.systemPrompt, rules + chromeRule),
    // Settings kept in a file (a string) can't be added to; the chat then has notes of its own.
    ...(ticketFolder === null || typeof base.settings === "string"
      ? {}
      : {
          settings: {
            ...base.settings,
            autoMemoryDirectory: notesFolder(home, ticketFolder.projectFolder),
          },
        }),
    ...(mcpServers === undefined ? {} : { mcpServers: withCcdMcpServers(mcpServers) }),
    ...(base.allowedTools === undefined
      ? {}
      : {
          allowedTools: [
            ...new Set([...base.allowedTools, ...CCD_MCP_SERVERS.map((name) => `mcp__${name}__*`)]),
          ],
        }),
    sandbox: {
      ...base.sandbox,
      filesystem: {
        ...base.sandbox?.filesystem,
        denyRead: [
          ...new Set([
            ...(base.sandbox?.filesystem?.denyRead ?? []),
            ...secretFolders(home),
            ...LOGIN_SECRETS.map((name) => `${loginFolders(home)}/*/.claude/${name}`),
          ]),
        ],
        denyWrite: [
          ...new Set([
            ...(base.sandbox?.filesystem?.denyWrite ?? []),
            ...serverFolders(home),
            loginFolders(home),
            ...(repository === undefined ? [] : neverIn(repository)),
            ...mainRepositories.flatMap((common) => [...neverIn(common), `${common}/worktrees`]),
            // A folder of several is no repository itself: one made there would name its own programs.
            ...((ticketFolder === null && mainRepositories.length === 0) || base.cwd === undefined
              ? []
              : [`${base.cwd}/.git`]),
          ]),
        ],
      },
    },
    disallowedTools: [
      ...new Set([
        ...(base.disallowedTools ?? []),
        ...DISALLOWED_TOOLS,
        ...(input.mainSession ? MAIN_SESSION_DISALLOWED_TOOLS : []),
        ...(input.subSession ? SUB_SESSION_DISALLOWED_TOOLS : []),
        ...(input.liveStep == null ? [] : LIVE_STEP_DISALLOWED_TOOLS),
        ...loginFileRules(home),
      ]),
    ],
  };
  if (ticketFolder !== null && ticketFolder.gitData.length > 0) {
    options.sandbox = withGitData(options.sandbox, ticketFolder.gitData);
  }
  yield* assertSharedHomeQuery(options, login?.configDir ?? null);
  return options;
});
