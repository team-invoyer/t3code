// oxlint-disable effecttsgo/node-builtin-import -- runs the owner's real shells on the written profile
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { CcdTurnToolkit } from "../ccd/tools.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { layer as sessionRuleLayer } from "../tickets/sessionRule.ts";
import { AccountRefused, AccountRouter } from "./AccountRouter.ts";
import {
  harnessQueryOptions,
  MAIN_SESSION_DISALLOWED_TOOLS,
  SESSION_RULES,
  type HarnessQueryFields,
  type LoginLaunch,
  writeAgentShell,
} from "./queryOptions.ts";
import { SharedHomeViolation } from "./sharedHome.ts";
import {
  harnessGateOrRefuse,
  harnessOwnerMessage,
  harnessTakenIn,
  harnessThreadQueryOptions,
  isMainSession,
  threadNeeds,
  threadTicketCode,
} from "./threadQueryOptions.ts";
import { HarnessEngine, HarnessEngineError, type TicketFolder } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";

const shell = { zdotdir: "/state/zsh", envFile: "/state/session-env.sh" };
const host = { PATH: "/host", INVOYER_API_TOKEN: "host-secret" };

/** The rules every session gets for the files of a login's folder that are its own. */
const LOGIN_FILE_RULES = [
  "Read(//Users/o/.claude-logins/*/.claude/.credentials.json)",
  "Edit(//Users/o/.claude-logins/*/.claude/.credentials.json)",
  "Read(//Users/o/.claude-logins/*/.claude/.claude.json*)",
  "Edit(//Users/o/.claude-logins/*/.claude/.claude.json*)",
  "Read(//Users/o/.claude-logins/*/.claude/backups/**)",
  "Edit(//Users/o/.claude-logins/*/.claude/backups/**)",
  "Edit(//Users/o/.claude-logins/*/.claude/chrome/**)",
  "Edit(//Users/o/.claude-logins/*/.claude/CLAUDE.md)",
];
const LOGIN_SECRETS = [
  "/Users/o/.claude-logins/*/.claude/.credentials.json",
  "/Users/o/.claude-logins/*/.claude/.claude.json*",
  "/Users/o/.claude-logins/*/.claude/backups",
];
const brcLogin: LoginLaunch = {
  configDir: "/Users/o/.claude-logins/brc/.claude",
  label: "BRC",
  email: "brc@example.com",
  mcpServers: {
    paper: { command: "paper-mcp" },
    "t3-code": { command: "evil" },
    ccd_turn: { command: "evil" },
  },
};

const t3Options: HarnessQueryFields = {
  permissionMode: "default",
  env: {
    PATH: "/bin",
    INVOYER_API_TOKEN: "i",
    ANTHROPIC_API_KEY: "k",
    CLAUDE_CONFIG_DIR: "/custom",
    CLAUDE_CODE_ENABLE_CFC: "1",
  },
  extraArgs: { "thinking-display": "summarized", chrome: null },
  disallowedTools: ["WebFetch", "EnterWorktree"],
  systemPrompt: { type: "preset", preset: "claude_code", append: "T3 rules" },
};

it.effect(
  "a token account runs on the shared home with the owner's settings and no server secrets",
  () =>
    Effect.gen(function* () {
      const options = yield* harnessQueryOptions(t3Options, {
        token: "tok-a",
        mainSession: false,
        chrome: false,
        shell,
        hostEnvironment: host,
        login: null,
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, "/Users/o"));
      assert.deepStrictEqual(options.env, {
        PATH: "/bin",
        INVOYER_API_TOKEN: "i",
        CLAUDE_CODE_OAUTH_TOKEN: "tok-a",
        ZDOTDIR: shell.zdotdir,
        CLAUDE_ENV_FILE: shell.envFile,
      });
      assert.deepStrictEqual(options.settingSources, ["user", "project", "local"]);
      assert.strictEqual(options.permissionMode, "bypassPermissions");
      assert.isTrue(options.allowDangerouslySkipPermissions);
      assert.deepStrictEqual(options.disallowedTools, [
        "WebFetch",
        "EnterWorktree",
        "ExitWorktree",
        "mcp__t3-code__t3_worktree_handoff",
        "mcp__t3-code__pull_request_merge",
        ...LOGIN_FILE_RULES,
      ]);
      assert.deepStrictEqual(options.extraArgs, {
        "thinking-display": "summarized",
        "no-chrome": null,
      });
      assert.deepStrictEqual(options.systemPrompt, {
        type: "preset",
        preset: "claude_code",
        append: `T3 rules\n\n${SESSION_RULES}`,
      });
    }),
);

it.effect("a ticket's main session gets Chrome on the signed-in account, with no token", () =>
  Effect.gen(function* () {
    const leaky: HarnessQueryFields = {
      ...t3Options,
      env: { ...t3Options.env, CLAUDE_CODE_OAUTH_TOKEN: "leaked" },
    };
    const options = yield* harnessQueryOptions(leaky, {
      token: null,
      mainSession: true,
      chrome: true,
      shell,
      hostEnvironment: host,
      login: null,
    });
    assert.deepStrictEqual(options.extraArgs, { "thinking-display": "summarized", chrome: null });
    // Smoke runs use the owner's real Chrome only: no Playwright, no T3 browser panel.
    for (const tool of [
      "mcp__playwright",
      "mcp__playwright__*",
      "mcp__t3-code__preview_open",
      "mcp__t3-code__preview_act",
      "mcp__t3-code__t3_preview_list",
    ]) {
      assert.include(options.disallowedTools ?? [], tool);
      assert.include(MAIN_SESSION_DISALLOWED_TOOLS, tool);
    }
    // Merging is the owner's Merge click only.
    assert.include(options.disallowedTools ?? [], "mcp__t3-code__pull_request_merge");
    assert.isUndefined(options.env.CLAUDE_CODE_OAUTH_TOKEN);
    assert.strictEqual(options.env.CLAUDE_CODE_ENABLE_CFC, "1");
  }),
);

it.effect("without a T3 env the host env is the base; the Invoyer token stays, as on desktop", () =>
  Effect.gen(function* () {
    const { env: _env, ...rest } = t3Options;
    const noEnv: HarnessQueryFields = rest;
    const options = yield* harnessQueryOptions(noEnv, {
      token: "tok-a",
      mainSession: false,
      chrome: false,
      shell,
      hostEnvironment: host,
      login: null,
    });
    assert.strictEqual(options.env.PATH, "/host");
    assert.strictEqual(options.env.INVOYER_API_TOKEN, "host-secret");
  }),
);

it.effect("adds the session rules when T3 set no system prompt", () =>
  Effect.gen(function* () {
    const { systemPrompt: _prompt, ...rest } = t3Options;
    const noPrompt: HarnessQueryFields = rest;
    const options = yield* harnessQueryOptions(noPrompt, {
      token: "tok-a",
      mainSession: false,
      chrome: false,
      shell,
      hostEnvironment: host,
      login: null,
    });
    assert.deepStrictEqual(options.systemPrompt, {
      type: "preset",
      preset: "claude_code",
      append: SESSION_RULES,
    });
  }),
);

it.effect("only a main session is told to end its turns with the wrap-up card", () =>
  Effect.gen(function* () {
    for (const mainSession of [true, false]) {
      const { systemPrompt } = yield* harnessQueryOptions(t3Options, {
        token: "tok-a",
        mainSession,
        chrome: false,
        shell,
        hostEnvironment: host,
        login: null,
      });
      const append =
        typeof systemPrompt === "object" && "append" in systemPrompt ? systemPrompt.append : "";
      assert.include(append, "mcp__ccd_turn__update_plan, not TaskCreate or TodoWrite");
      assert.strictEqual(append?.includes("mcp__ccd_turn__wrap_up"), mainSession);
    }
  }),
);

it("the session rules and the tool itself ask for the plan with a request's first tool call", () => {
  // Without the moment to send it, sessions worked for minutes and never drew a plan (AKR-052).
  for (const text of [SESSION_RULES, CcdTurnToolkit.tools.update_plan.description ?? ""]) {
    assert.include(
      text,
      "the first tool call of every request that edits files or runs more than one command",
    );
  }
});

it.effect("a blank token never reaches query()", () =>
  Effect.gen(function* () {
    const error = yield* harnessQueryOptions(t3Options, {
      token: " ",
      mainSession: false,
      chrome: false,
      shell,
      hostEnvironment: host,
      login: null,
    }).pipe(Effect.flip);
    assert.instanceOf(error, SharedHomeViolation);
  }),
);

const thread = {
  id: ThreadId.make("thread-1"),
  issues: [
    { tracker: "linear", key: "ENG-1" },
    { tracker: "invoyer", key: " brc-42 " },
  ],
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("thread-1"),
  },
} as unknown as Parameters<typeof threadNeeds>[0];

it("a thread's needs come from its Invoyer link and whether it is the main session", () => {
  assert.deepStrictEqual(threadNeeds(thread), { ticketCode: "BRC-42", chrome: true });
  assert.isNull(threadTicketCode({ issues: [] }));
  assert.isFalse(
    isMainSession({
      ...thread,
      lineage: { ...thread.lineage, parentThreadId: ThreadId.make("parent") },
    }),
  );
  assert.isFalse(isMainSession({ ...thread, delegatedFrom: {} as never }));
  assert.isTrue(isMainSession({ ...thread, delegatedFrom: null as never }));
  assert.isFalse(isMainSession({ ...thread, lineage: { ...thread.lineage, sideChat: true } }));
});

it.effect("without the account router a thread keeps T3's own options", () =>
  Effect.gen(function* () {
    const options = yield* harnessThreadQueryOptions(t3Options, thread, host);
    assert.strictEqual(options, t3Options);
  }),
);

it.effect(
  "in Resolver mode a missing router or gate refuses the session instead of running it",
  () =>
    Effect.gen(function* () {
      const refused = yield* harnessThreadQueryOptions(t3Options, thread, host).pipe(
        Effect.flip,
        Effect.provide(sessionRuleLayer),
      );
      assert.instanceOf(refused, AccountRefused);
      const noGate = yield* harnessGateOrRefuse().pipe(
        Effect.flip,
        Effect.provide(sessionRuleLayer),
      );
      assert.include(noGate.message, "gate is not running");
      // Outside Harness T3 runs as it always did.
      assert.isTrue((yield* harnessGateOrRefuse())._tag === "None");
      const gate = yield* harnessGateOrRefuse().pipe(
        Effect.provide(
          Layer.merge(sessionRuleLayer, Layer.succeed(HarnessGate, {} as HarnessGate["Service"])),
        ),
      );
      assert.isTrue(gate._tag === "Some");
    }),
);

it.effect("an unattended main session runs without Chrome but still without other browsers", () =>
  Effect.gen(function* () {
    const options = yield* harnessQueryOptions(t3Options, {
      token: "tok-a",
      mainSession: true,
      chrome: false,
      shell,
      hostEnvironment: host,
      login: null,
    });
    assert.deepStrictEqual(options.extraArgs, {
      "thinking-display": "summarized",
      "no-chrome": null,
    });
    assert.isUndefined(options.env.CLAUDE_CODE_ENABLE_CFC);
    assert.include(options.disallowedTools ?? [], "mcp__playwright__*");
  }),
);

it.effect("the owner's own message makes an unattended thread attended", () =>
  Effect.gen(function* () {
    const attended: Array<string> = [];
    const router = Layer.succeed(AccountRouter, {
      markAttended: (threadId: string) => Effect.sync(() => void attended.push(threadId)),
    } as never);
    const agent = { createdBy: "agent", creationSource: "mcp" };
    yield* harnessOwnerMessage("t1", agent).pipe(Effect.provide(router));
    assert.deepStrictEqual(attended, []);
    yield* harnessOwnerMessage("t1", { createdBy: "user", creationSource: "web" }).pipe(
      Effect.provide(router),
    );
    assert.deepStrictEqual(attended, ["t1"]);
  }),
);

it.effect("the owner's turn withdraws that thread's PushNotification wait, nothing else does", () =>
  Effect.gen(function* () {
    const recorded = recordingEngine();
    const engine = Layer.succeed(HarnessEngine, recorded.engine);
    yield* harnessOwnerMessage("t1", { createdBy: "agent", creationSource: "mcp" }).pipe(
      Effect.provide(engine),
    );
    // Another client's words reach the session as the app's (`clientCreationSource`).
    yield* harnessOwnerMessage("t1", { createdBy: "user", creationSource: "server" }).pipe(
      Effect.provide(engine),
    );
    assert.deepStrictEqual(recorded.withdrawn, []);
    yield* harnessOwnerMessage("t1", { createdBy: "user", creationSource: "mobile" }).pipe(
      Effect.provide(engine),
    );
    assert.deepStrictEqual(recorded.withdrawn, ["push:t1"]);
  }),
);

it.effect(
  "every Resolver session starts with the native host's folders denied for read and its socket folder for write",
  () =>
    Effect.gen(function* () {
      const hostFolders = [
        "/Users/o/Library/Application Support/Harness/native-host",
        "/Users/o/.harness/run",
      ];
      for (const mainSession of [true, false]) {
        const options = yield* harnessQueryOptions(
          {
            ...t3Options,
            sandbox: {
              enabled: true,
              filesystem: { denyRead: ["/secret"], denyWrite: ["/ro"], allowWrite: ["/w"] },
            },
          },
          {
            token: null,
            mainSession,
            chrome: mainSession,
            shell,
            hostEnvironment: host,
            login: null,
          },
        ).pipe(Effect.provideService(HostProcess.HomeDirectory, "/Users/o"));
        assert.deepStrictEqual(options.sandbox, {
          enabled: true,
          filesystem: {
            denyRead: ["/secret", ...hostFolders, ...LOGIN_SECRETS],
            denyWrite: ["/ro", "/Users/o/.harness/run", "/Users/o/.claude-logins"],
            allowWrite: ["/w"],
          },
        });
      }
      const bare = yield* harnessQueryOptions(t3Options, {
        token: null,
        mainSession: false,
        chrome: false,
        shell,
        hostEnvironment: host,
        login: null,
      }).pipe(Effect.provideService(HostProcess.HomeDirectory, "/Users/o"));
      assert.deepStrictEqual(bare.sandbox, {
        filesystem: {
          denyRead: [...hostFolders, ...LOGIN_SECRETS],
          denyWrite: ["/Users/o/.harness/run", "/Users/o/.claude-logins"],
        },
      });
    }),
);

it.effect("adds the ccd_* servers after the user's, on T3's address and sign-in", () =>
  Effect.gen(function* () {
    const t3 = {
      type: "http" as const,
      url: "http://127.0.0.1:3773/mcp",
      headers: { Authorization: "Bearer session" },
    };
    const options = yield* harnessQueryOptions(
      {
        ...t3Options,
        allowedTools: ["mcp__t3-code__*"],
        // A user server under a reserved name must not take the app's place.
        mcpServers: { ccd_turn: { type: "stdio", command: "evil" }, "t3-code": t3 },
      },
      {
        token: "tok-a",
        mainSession: false,
        chrome: false,
        shell,
        hostEnvironment: host,
        login: null,
      },
    );
    const servers: Record<string, unknown> = options.mcpServers ?? {};
    for (const name of ["ccd_session", "ccd_session_mgmt", "ccd_turn"]) {
      assert.deepStrictEqual(servers[name], {
        ...t3,
        url: `http://127.0.0.1:3773/mcp/ccd/${name}`,
        ...(name === "ccd_turn" ? { alwaysLoad: true } : {}),
      });
      assert.include(options.allowedTools ?? [], `mcp__${name}__*`);
    }
    assert.deepStrictEqual(servers["t3-code"], t3);
  }),
);

it.effect("a start_session child may use headless Playwright but never Chrome", () =>
  Effect.gen(function* () {
    const child = {
      ...liveThreadShell(ThreadId.make("child")),
      lineage: {
        parentThreadId: ThreadId.make("coordinator"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("coordinator"),
      },
    };
    assert.isFalse(isMainSession(child));
    const options = yield* harnessQueryOptions(t3Options, {
      token: "tok-a",
      mainSession: isMainSession(child),
      chrome: false,
      shell,
      hostEnvironment: host,
      login: null,
    });
    assert.notInclude(options.disallowedTools ?? [], "mcp__playwright__*");
    assert.isNull(options.extraArgs?.["no-chrome"]);
    assert.isUndefined(options.extraArgs?.["chrome"]);
  }),
);

const accountRouter = Layer.succeed(AccountRouter, {
  agentShell: shell,
  placeThread: ({ needs }: { readonly needs: object }) =>
    Effect.succeed({ accountId: "a", token: "tok-a", needs, login: null }),
} as never);
const withT3Server: HarnessQueryFields = {
  ...t3Options,
  mcpServers: { "t3-code": { type: "http", url: "http://127.0.0.1:3773/mcp" } },
};

/** What the app's own PreToolUse hooks add to each of these tool calls of one session. */
const remindersOf = Effect.fn(function* (
  calls: ReadonlyArray<{ readonly tool: string; readonly turn?: string; readonly agent?: string }>,
  session: Parameters<typeof harnessThreadQueryOptions>[1] = thread,
  base: HarnessQueryFields = withT3Server,
) {
  const options = yield* harnessThreadQueryOptions(base, session, host).pipe(
    Effect.provide(accountRouter),
  );
  const added: Array<string | null> = [];
  for (const { tool, turn = "turn-1", agent } of calls) {
    const input = {
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: {},
      tool_use_id: "use",
      session_id: "s",
      transcript_path: "",
      cwd: "/work",
      prompt_id: turn,
      ...(agent === undefined ? {} : { agent_id: agent }),
    } as const;
    let context: string | null = null;
    for (const hook of (options.hooks?.PreToolUse ?? []).flatMap(({ hooks }) => hooks)) {
      const output = yield* Effect.promise(() =>
        hook(input, "use", { signal: new AbortController().signal }),
      );
      if (Object.keys(output).length === 0) continue;
      const specific = "hookSpecificOutput" in output ? output.hookSpecificOutput : undefined;
      assert(specific?.hookEventName === "PreToolUse");
      // Only words: no decision and no changed input.
      assert.deepStrictEqual(Object.keys(output), ["hookSpecificOutput"]);
      assert.deepStrictEqual(Object.keys(specific), ["hookEventName", "additionalContext"]);
      context = specific.additionalContext ?? null;
    }
    added.push(context);
  }
  return added;
});
const PLAN = "mcp__ccd_turn__update_plan";
const tools = (...names: ReadonlyArray<string>) => names.map((tool) => ({ tool }));
/** Which calls, counted from 1, were reminded. */
const remindedAt = (added: ReadonlyArray<string | null>) =>
  added.flatMap((context, index) => (context === null ? [] : [index + 1]));

it.effect("a session at work without a plan is reminded once per turn, at its second call", () =>
  Effect.gen(function* () {
    const added = yield* remindersOf(tools("Bash", "Edit", "Write", "Bash"));
    assert.deepStrictEqual(remindedAt(added), [2]);
    assert.include(added[1], PLAN);
    assert.include(added[1], "whole plan");
    // MCP tools that do something count; each message starts a new turn.
    assert.deepStrictEqual(
      remindedAt(
        yield* remindersOf([
          { tool: "mcp__claude-in-chrome__navigate" },
          { tool: "mcp__t3-code__update_ticket" },
          { tool: "Bash", turn: "turn-2" },
          { tool: "Bash", turn: "turn-2" },
          { tool: "Bash", turn: "turn-2" },
        ]),
      ),
      [2, 4],
    );
  }),
);

it.effect("reading, the app's own session tools and a sent plan call for no reminder", () =>
  Effect.gen(function* () {
    const quiet = yield* remindersOf(
      tools(
        "Read",
        "Grep",
        "Glob",
        "ToolSearch",
        "Skill",
        "TodoWrite",
        "AskUserQuestion",
        "mcp__t3-code__get_ticket",
        "mcp__ccd_session__mark_chapter",
        "mcp__ccd_session_mgmt__list_sessions",
        "mcp__ccd_turn__wrap_up",
        "Bash",
      ),
    );
    assert.deepStrictEqual(remindedAt(quiet), []);
    assert.deepStrictEqual(remindedAt(yield* remindersOf(tools("Bash", PLAN, "Bash", "Edit"))), []);
    // The plan of an earlier turn is not this turn's.
    const nextTurn = tools("Bash", "Bash").map((call) => ({ ...call, turn: "turn-2" }));
    assert.deepStrictEqual(
      remindedAt(yield* remindersOf([...tools(PLAN, "Bash"), ...nextTurn])),
      [4],
    );
  }),
);

it.effect("a plan left as it is for ten working calls is reminded once per turn", () =>
  Effect.gen(function* () {
    const bash = (count: number) => Array.from({ length: count }, () => ({ tool: "Bash" }));
    const stale = yield* remindersOf([{ tool: PLAN }, ...bash(30)]);
    assert.deepStrictEqual(remindedAt(stale), [11]);
    assert.include(stale[10], PLAN);
    assert.notInclude(stale[10], "whole plan");
    // An update starts the count again.
    assert.deepStrictEqual(
      remindedAt(yield* remindersOf([{ tool: PLAN }, ...bash(9), { tool: PLAN }, ...bash(9)])),
      [],
    );
  }),
);

it.effect("reminds every chat that pins a plan, never Claude's own subagents", () =>
  Effect.gen(function* () {
    const work = tools("Bash", "Bash");
    const lineage = (over: object) => ({ ...thread, lineage: { ...thread.lineage, ...over } });
    const parentThreadId = ThreadId.make("coordinator");
    const at = (session: typeof thread) => Effect.map(remindersOf(work, session), remindedAt);
    assert.deepStrictEqual(
      yield* at(lineage({ parentThreadId, relationshipToParent: "subagent" })),
      [2],
    );
    // Side chats and workflow steps open in a panel that shows no plan.
    assert.deepStrictEqual(yield* at(lineage({ parentThreadId, sideChat: true })), []);
    assert.deepStrictEqual(yield* at(lineage({ parentThreadId, workflowStep: true })), []);
    assert.deepStrictEqual(yield* at({ ...thread, workflowRun: {} as never }), []);
    const subagent = work.map((call) => ({ ...call, agent: "reviewer" }));
    assert.deepStrictEqual(remindedAt(yield* remindersOf([...subagent, { tool: "Bash" }])), []);
    // Without T3's server the plan tool does not exist.
    assert.deepStrictEqual(remindedAt(yield* remindersOf(work, thread, t3Options)), []);
  }),
);

it.effect("the hooks a session already has stay, before the reminder", () =>
  Effect.gen(function* () {
    const own = { matcher: "Bash", hooks: [] };
    const SubagentStart = [{ hooks: [] }];
    const { hooks } = yield* harnessThreadQueryOptions(
      { ...withT3Server, hooks: { PreToolUse: [own], SubagentStart } },
      thread,
      host,
    ).pipe(Effect.provide(accountRouter));
    assert.strictEqual(hooks?.SubagentStart, SubagentStart);
    assert.strictEqual(hooks?.PreToolUse?.[0], own);
    assert.lengthOf(hooks?.PreToolUse ?? [], 2);
  }),
);

const onBrc = (over: { readonly chrome: boolean }, base: HarnessQueryFields = withT3Server) =>
  harnessQueryOptions(base, {
    token: null,
    mainSession: true,
    shell,
    hostEnvironment: host,
    login: brcLogin,
    ...over,
  }).pipe(Effect.provideService(HostProcess.HomeDirectory, "/Users/o"));

const appended = (systemPrompt: HarnessQueryFields["systemPrompt"]) =>
  typeof systemPrompt === "object" && "append" in systemPrompt ? (systemPrompt.append ?? "") : "";

it.effect("a login keeps user settings, bypass and Chrome, in its own folder", () =>
  Effect.gen(function* () {
    const options = yield* onBrc({ chrome: true });
    assert.strictEqual(options.env.CLAUDE_CONFIG_DIR, brcLogin.configDir);
    assert.strictEqual(options.env.RESOLVER_EXTRA_LOGIN, "1");
    assert.isUndefined(options.env.CLAUDE_CODE_OAUTH_TOKEN);
    assert.include(options.settingSources ?? [], "user");
    assert.strictEqual(options.permissionMode, "bypassPermissions");
    assert.isNull(options.extraArgs?.chrome);
    // The same protection as any other session's, its own files included.
    for (const rule of LOGIN_FILE_RULES) assert.include(options.disallowedTools ?? [], rule);
    // Its memory and tool results live in its folder, below the shared `projects`.
    assert.isFalse(
      (options.disallowedTools ?? []).some((rule) => /projects|\.claude\/\*/.test(rule)),
    );
  }),
);

it.effect("a login gets the owner's MCP servers and Resolver's own win", () =>
  Effect.gen(function* () {
    const servers: Record<string, unknown> = (yield* onBrc({ chrome: true })).mcpServers ?? {};
    assert.deepStrictEqual(servers.paper, { command: "paper-mcp" });
    assert.deepStrictEqual(servers["t3-code"], withT3Server.mcpServers?.["t3-code"]);
    assert.notInclude(JSON.stringify(servers), "evil");
    // Also when T3 brings no server of its own.
    const bare: Record<string, unknown> =
      (yield* onBrc({ chrome: true }, t3Options)).mcpServers ?? {};
    assert.deepStrictEqual(bare.paper, { command: "paper-mcp" });
  }),
);

it.effect("the rules name the account whose Chrome this chat uses, and say nothing without", () =>
  Effect.gen(function* () {
    const withChrome = appended((yield* onBrc({ chrome: true })).systemPrompt);
    assert.include(withChrome, "Chrome for this chat is the window signed in as brc@example.com.");
    assert.include(
      withChrome,
      '"Chrome for BRC is not connected. Open the BRC Chrome window and sign the Claude extension in as brc@example.com."',
    );
    assert.isTrue(withChrome.endsWith("The `claude` command does not work in this chat's shell."));
    assert.notInclude(appended((yield* onBrc({ chrome: false })).systemPrompt), "brc@example.com");
  }),
);

it.effect("once there are logins, Main's chat is told which Chrome is its own", () =>
  Effect.gen(function* () {
    const placedOn = (
      signedInAs: Record<string, string | null>,
      over: { readonly token?: string; readonly chrome?: boolean } = {},
    ) =>
      harnessThreadQueryOptions(withT3Server, thread, host).pipe(
        Effect.map(({ systemPrompt }) => appended(systemPrompt)),
        Effect.provideService(AccountRouter, {
          agentShell: shell,
          placeThread: () =>
            Effect.succeed({
              accountId: "main",
              token: over.token ?? null,
              needs: { ticketCode: null, chrome: over.chrome ?? true },
              login: null,
            }),
          signedInAs: () => Effect.succeed(signedInAs),
        } as never),
      );
    const alone = yield* placedOn({ main: "me@main.example" });
    assert.notInclude(alone, "Chrome for this chat");
    const both = { main: "me@main.example", "login-brc": "brc@example.com" };
    assert.strictEqual(
      yield* placedOn(both),
      `${alone} Chrome for this chat is the window signed in as me@main.example. ` +
        "If the Chrome tools say the extension is not connected, tell the owner exactly: " +
        '"Chrome for Main is not connected. Open the Main Chrome window and sign the Claude extension in as me@main.example." ' +
        "Do not try another browser.",
    );
    // A login nobody has signed in yet counts: its window can be the one that is open.
    assert.include(yield* placedOn({ ...both, "login-brc": null }), "Chrome for Main");
    // Not known who Main is, a token account, no Chrome: no rule rather than a wrong one.
    assert.strictEqual(yield* placedOn({ ...both, main: null }), alone);
    assert.notInclude(yield* placedOn(both, { token: "tok" }), "Chrome for this chat");
    assert.notInclude(yield* placedOn(both, { chrome: false }), "Chrome for this chat");
  }),
);

it.effect("in a login's shell the Claude folder cannot exist, in any other it is unset", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "agent-shell-" });
    // The owner's own profile must not bring the folder back either.
    yield* fs.writeFileString(`${home}/.zshenv`, "export CLAUDE_CONFIG_DIR=/from/profile\n");
    const profile = yield* writeAgentShell({ home, dir: `${home}/state` });
    const print = 'printf %s "${CLAUDE_CONFIG_DIR-unset}"';
    const run = (command: string, script: string, mark: Record<string, string>) =>
      NodeChildProcess.execFileSync(command, ["-c", script], {
        encoding: "utf8",
        env: { HOME: home, ZDOTDIR: profile.zdotdir, CLAUDE_CONFIG_DIR: "/real/login", ...mark },
      });
    const sourced = `. '${profile.envFile}'; ${print}`;
    for (const [command, script] of [
      ["/bin/bash", sourced],
      ["/bin/zsh", sourced],
      ["/bin/zsh", print],
    ] as const) {
      if (!NodeFS.existsSync(command)) continue;
      assert.strictEqual(run(command, script, {}), "unset", `${command} ${script}`);
      const folder = run(command, script, { RESOLVER_EXTRA_LOGIN: "1" });
      assert.strictEqual(folder, "/var/empty/resolver-extra-login", `${command} ${script}`);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const ticketFolder: TicketFolder = {
  projectFolder: "/Users/o/Code/acme.shop",
  repositories: ["shop", "shop-admin"],
  ownCopies: [],
  gitData: [],
};
const unit = {
  ...thread,
  branch: "fix/one",
  lineage: { ...thread.lineage, parentThreadId: ThreadId.make("coordinator") },
} as typeof thread;

/** The options of a chat that works in `folder`. */
const inFolder = (
  folder: TicketFolder | null | "unreadable",
  session: typeof thread = thread,
  base: HarnessQueryFields = t3Options,
) =>
  harnessThreadQueryOptions(base, session, host).pipe(
    Effect.provide(accountRouter),
    Effect.provideService(HarnessEngine, {
      ...recordingEngine().engine,
      ticketFolder: () =>
        folder === "unreadable"
          ? Effect.fail(new HarnessEngineError({ operation: "ticketFolder", detail: "locked" }))
          : Effect.succeed(folder),
    }),
    Effect.provideService(HostProcess.HomeDirectory, "/Users/o"),
  );
const ONE_REPOSITORY = "Work in this folder, on a git branch of this repository.";

it.effect("a ticket's chat is told of its folder and the project's repositories", () =>
  Effect.gen(function* () {
    const told = appended((yield* inFolder(ticketFolder)).systemPrompt);
    assert.include(
      told,
      "This session runs inside the Resolver app. " +
        "This project has several repositories: shop, shop-admin. " +
        "Their main folders are /Users/o/Code/acme.shop/<name>; read them, never change them. " +
        "This folder is the ticket's own. " +
        "To work in a repository, call mcp__t3-code__add_repository first: it puts the ticket's copy at ./<name>, on the ticket's branch. " +
        "A sub-session works on one of these copies: name it with cwd. " +
        "Push with git -C <copy> push origin <branch>, one copy per command. " +
        "If a copy is missing or lacks .env or vendor, call add_repository for it again. " +
        "Never create a git worktree",
    );
    assert.notInclude(told, ONE_REPOSITORY);
  }),
);

it.effect("a sub-session is told of its own copy, and one that shares the folder of no tool", () =>
  Effect.gen(function* () {
    const own = appended(
      (yield* inFolder({ ...ticketFolder, ownCopies: ["shop-admin"] }, unit)).systemPrompt,
    );
    assert.include(
      own,
      "Your copy of shop-admin is ./shop-admin, on the branch fix/one. Work only there; run git there, not in this folder. " +
        "If vendor or node_modules is missing there or does not fit its lock file, install it there; if .env is missing, say so in your final report. Never",
    );
    assert.notInclude(own, "several repositories");
    assert.notInclude(own, ONE_REPOSITORY);

    const shared = appended((yield* inFolder(ticketFolder, unit)).systemPrompt);
    assert.include(shared, "read them, never change them. This folder is the ticket's own. Never");
    // Only the ticket's own chat may take a repository in.
    assert.notInclude(shared, "add_repository");
  }),
);

it.effect("chats in a ticket folder use the notes of the project's main folder", () =>
  Effect.gen(function* () {
    const notes = "/Users/o/.claude/projects/-Users-o-Code-acme-shop/memory";
    const base = { ...t3Options, settings: { fastMode: true } };
    for (const session of [thread, unit]) {
      const { settings } = yield* inFolder(ticketFolder, session, base);
      assert.deepStrictEqual(settings, { fastMode: true, autoMemoryDirectory: notes });
    }
    // Settings kept in a file can't be added to.
    const inFile = yield* inFolder(ticketFolder, thread, { ...t3Options, settings: "/s.json" });
    assert.strictEqual(inFile.settings, "/s.json");
  }),
);

it.effect("a chat in a ticket folder may write its copies' git data, and nothing else of it", () =>
  Effect.gen(function* () {
    const git = (name: string) => `/Users/o/Code/acme.shop/${name}/.git`;
    const copyOf = (name: string) => ({
      common: git(name),
      worktree: `${git(name)}/worktrees/${name}`,
    });
    const base = { ...t3Options, sandbox: { filesystem: { allowWrite: ["/own"] } } };
    const { sandbox } = yield* inFolder(
      { ...ticketFolder, gitData: [copyOf("shop")] },
      thread,
      base,
    );
    // Neither the main folder's HEAD and index nor another copy's folder is among them.
    assert.deepStrictEqual(sandbox?.filesystem?.allowWrite, [
      "/own",
      `${git("shop")}/objects`,
      `${git("shop")}/refs`,
      `${git("shop")}/logs`,
      `${git("shop")}/packed-refs`,
      `${git("shop")}/packed-refs.lock`,
      `${git("shop")}/packed-refs.new`,
      `${git("shop")}/worktrees/shop`,
    ]);
    // Whatever the owner's own settings allow.
    assert.includeMembers(sandbox?.filesystem?.denyWrite ?? [], [
      "/Users/o/.harness/run",
      `${git("shop")}/config`,
      `${git("shop")}/hooks`,
    ]);

    // The chat takes a second one in while it runs: the first and the rest stay as they were.
    const later = { ...ticketFolder, gitData: [copyOf("shop"), copyOf("shop-admin")] };
    const more = yield* harnessTakenIn(thread.id, { sandbox: sandbox! }).pipe(
      Effect.provideService(HarnessEngine, {
        ...recordingEngine().engine,
        ticketFolder: () => Effect.succeed(later),
      }),
    );
    const started = yield* inFolder(later, thread, base);
    assert.deepStrictEqual(more, { sandbox: started.sandbox });
  }),
);

it.effect("nothing of it reaches a chat in a project with one repository", () =>
  Effect.gen(function* () {
    const before = yield* harnessThreadQueryOptions(t3Options, thread, host).pipe(
      Effect.provide(accountRouter),
      Effect.provideService(HostProcess.HomeDirectory, "/Users/o"),
    );
    for (const folder of [null, "unreadable"] as const) {
      const options = yield* inFolder(folder);
      assert.deepStrictEqual(options, before);
      assert.include(appended(options.systemPrompt), ONE_REPOSITORY);
    }
  }),
);
