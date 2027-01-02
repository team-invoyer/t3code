// oxlint-disable effecttsgo/node-builtin-import -- owner-run proof against the real ~/.claude home: reads the Keychain and the SDK transcript directly
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  query,
  type CanUseTool,
  type McpServerStatus,
  type Options,
  type SDKMessage,
  type SDKSystemMessage,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { ensureLinkedHome, ownerMcpServers, readLoginIdentity } from "./linkedHome.ts";
import { harnessQueryOptions, writeAgentShell } from "./queryOptions.ts";
import { assertSharedHomeQuery, buildAccountEnvironment } from "./sharedHome.ts";

// Owner-run proof before U4: HARNESS_PROOF=1 with the account token stored in the
// Keychain item "harness-proof". It spends real model turns.
const PROOF_ENABLED = process.env.HARNESS_PROOF === "1";
// HARNESS_PROOF_LOGIN=def runs the proof for that extra login instead; it needs no stored token.
const PROOF_LOGIN = process.env.HARNESS_PROOF_LOGIN ?? "";
// SDK prompts are not recorded as human turns; the owner decides, so the chat-turn check can be skipped.
const SKIP_CHAT_TURN = process.env.HARNESS_PROOF_SKIP_CHAT_TURN === "1";
// The desktop app injects the 1Password tools into its own sessions; the owner decides whether SDK sessions need them.
const EXPECT_1PASSWORD = process.env.HARNESS_PROOF_EXPECT_1PASSWORD === "1";
const CLAUDE_HOME = NodePath.join(NodeOS.homedir(), ".claude");
const QUESTION = "pick";
// The workspace strips the SDK's bundled binaries, so the proof starts the owner's claude.
const ownerClaudeExecutable = () =>
  process.env.HARNESS_CLAUDE_BIN ??
  NodeChildProcess.execFileSync("which", ["claude"], { encoding: "utf8" }).trim();

type TranscriptLine = Record<string, unknown> & {
  readonly type?: string;
  readonly message?: { readonly content?: unknown };
};

const contentBlocks = (line: TranscriptLine): ReadonlyArray<Record<string, unknown>> =>
  Array.isArray(line.message?.content)
    ? (line.message.content as Array<Record<string, unknown>>)
    : [];

const OWNER_MCP_SERVERS = ["paper", "playwright", "context7", "lerd"];
const CHROME_TOOLS = ["navigate", "read_page", "computer", "tabs_context_mcp"];
const ONEPASSWORD_TOOLS = ["request_credentials", "autofill_credential"];

const initOf = (messages: ReadonlyArray<SDKMessage>): SDKSystemMessage | undefined =>
  messages.find(
    (message): message is SDKSystemMessage =>
      message.type === "system" && message.subtype === "init",
  );

// MCP servers can still be pending at system/init, so poll a turn-less session until they connect.
const pollMcpStatus = (options: Options) =>
  Effect.promise(async () => {
    let release = () => {};
    const idle = new Promise<void>((resolve) => (release = resolve));
    const session = query({
      prompt: {
        [Symbol.asyncIterator]: () => ({
          next: () => idle.then(() => ({ done: true as const, value: undefined })),
        }),
      },
      options,
    });
    let last: Array<McpServerStatus> = [];
    const connected = (name: string) =>
      last.find((entry) => entry.name === name)?.status === "connected";
    try {
      // The caller asserts on the last status, which names the server that never connected.
      await expect
        .poll(
          async () => {
            last = await session.mcpServerStatus();
            return OWNER_MCP_SERVERS.every(connected);
          },
          { interval: 500, timeout: 20_000 },
        )
        .toBe(true)
        .catch(() => undefined);
    } finally {
      release();
      session.close();
    }
    return last;
  });

const runTurn = (prompt: string, options: Options) =>
  Effect.promise(async () => {
    const messages: Array<SDKMessage> = [];
    for await (const message of query({ prompt, options })) messages.push(message);
    return messages;
  });

const proofFolder = () => {
  const cwd = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "harness-proof-")),
  );
  NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd });
  return cwd;
};

/** What every proof session starts with, before an account is chosen. */
const proofOptions = (cwd: string) =>
  ({
    cwd,
    pathToClaudeCodeExecutable: ownerClaudeExecutable(),
    settingSources: ["user", "project", "local"],
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    model: "claude-haiku-4-5",
  }) satisfies Options;

/** Spends real turns: the owner's hooks, servers, skills, transcripts, clicks and chat turns. */
const proveOwnerRules = Effect.fn(function* (cwd: string, options: Options) {
  let askedQuestion = false;
  const canUseTool: CanUseTool = async (toolName, input) => {
    if (toolName !== "AskUserQuestion") return { behavior: "allow", updatedInput: input };
    askedQuestion = true;
    const questions = (input.questions ?? []) as Array<{ readonly question: string }>;
    return {
      behavior: "allow",
      updatedInput: {
        questions,
        answers: Object.fromEntries(questions.map((entry) => [entry.question, "A"])),
      },
    };
  };
  const base: Options = { ...options, canUseTool };

  const first = yield* runTurn(
    "Run exactly this Bash command once and report its output verbatim: cat ~/.claude/smoke-gate/no-prod-server.json",
    base,
  );
  const sessionId = first.find((message) => message.type === "system")?.session_id ?? "";
  assert.notStrictEqual(sessionId, "", "query() reported no session id");
  const init = initOf(first);
  assert.isDefined(init, "query() emitted no system/init");
  const statuses = yield* pollMcpStatus(base);
  const lastStatus = JSON.stringify(statuses.map((entry) => [entry.name, entry.status]));
  for (const name of OWNER_MCP_SERVERS) {
    const server = statuses.find((entry) => entry.name === name);
    assert.strictEqual(
      server?.status,
      "connected",
      `user-scope MCP server ${name} after 20 s: ${lastStatus}`,
    );
  }
  assert.isTrue(
    init?.skills.some((skill) => skill.startsWith("superpowers:")),
    "the owner's plugin skills are missing",
  );

  const toolResults = JSON.stringify(first.filter((message) => message.type === "user"));
  assert.include(toolResults, "SIGN-OFF GATE", "the owner's PreToolUse smoke gate did not run");

  yield* runTurn(
    `Ask me one question with AskUserQuestion: question "${QUESTION}", options A and B. Then stop.`,
    { ...base, resume: sessionId },
  );
  assert.isTrue(askedQuestion, "canUseTool never saw AskUserQuestion");
  yield* runTurn("approve deadbeef", { ...base, resume: sessionId });

  const transcriptDir = NodePath.join(CLAUDE_HOME, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const transcriptPath = NodePath.join(transcriptDir, `${sessionId}.jsonl`);
  assert.isTrue(NodeFS.existsSync(transcriptPath), `no transcript at ${transcriptPath}`);
  const lines = NodeFS.readFileSync(transcriptPath, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as TranscriptLine);
  assert.isTrue(lines.some((line) => line.sessionId === sessionId));

  // Mirrors clicked_answers() in the owner's smoke_gate.py.
  const askedBy = new Map<unknown, unknown>();
  for (const line of lines) {
    if (line.isSidechain || line.type !== "assistant") continue;
    for (const block of contentBlocks(line)) {
      const input = (block.input ?? {}) as Record<string, unknown>;
      if (block.type === "tool_use" && block.name === "AskUserQuestion" && !input.answers) {
        askedBy.set(block.id, line.uuid);
      }
    }
  }
  const click = lines.find(
    (line) =>
      line.type === "user" &&
      !line.isSidechain &&
      contentBlocks(line).some(
        (block) =>
          block.type === "tool_result" &&
          askedBy.has(block.tool_use_id) &&
          line.sourceToolAssistantUUID === askedBy.get(block.tool_use_id),
      ),
  );
  assert.isDefined(click, "no AskUserQuestion answer line the smoke gate can read");
  assert.isFalse(Number.isNaN(Date.parse(String(click?.timestamp))));
  const answers = ((click?.toolUseResult ?? {}) as { answers?: Record<string, string> }).answers;
  assert.deepStrictEqual(Object.values(answers ?? {}), ["A"]);

  // Mirrors human_texts() in the owner's smoke_gate.py.
  const chat = lines.find((line) => {
    if (line.type !== "user" || line.isSidechain || line.isMeta) return false;
    const origin = line.origin as { kind?: string } | undefined;
    if (origin?.kind !== "human" || line.turnOrigin !== "human") return false;
    const content = line.message?.content;
    const text =
      typeof content === "string"
        ? content
        : contentBlocks(line)
            .filter((block) => block.type === "text")
            .map((block) => String(block.text ?? ""))
            .join("\n");
    return text.includes("approve deadbeef");
  });
  if (!SKIP_CHAT_TURN) assert.isDefined(chat, "the chat turn is not recorded as a human turn");
});

it.live.skipIf(!PROOF_ENABLED || PROOF_LOGIN !== "")(
  "a shared claude home keeps the owner's hooks, transcripts, clicks and chat turns",
  () =>
    Effect.gen(function* () {
      const token = NodeChildProcess.execFileSync(
        "security",
        ["find-generic-password", "-s", "harness-proof", "-w"],
        { encoding: "utf8" },
      ).trim();
      const cwd = proofFolder();
      const env = yield* buildAccountEnvironment({
        token,
        base: { ...process.env },
        configDir: null,
      });
      const base: Options = { ...proofOptions(cwd), env };
      yield* assertSharedHomeQuery(base, null);
      yield* proveOwnerRules(cwd, base);

      // The signed-in account carries no token; --chrome is the main session's flag.
      const signedInEnv = yield* buildAccountEnvironment({
        token: null,
        base: { ...process.env },
        configDir: null,
      });
      const chromeOptions: Options = {
        ...base,
        env: signedInEnv,
        extraArgs: { chrome: null },
      };
      yield* assertSharedHomeQuery(chromeOptions, null);
      const chromeInit = initOf(yield* runTurn("Reply with OK.", chromeOptions));
      assert.isDefined(chromeInit, "the --chrome query emitted no system/init");
      for (const tool of [...CHROME_TOOLS, ...(EXPECT_1PASSWORD ? ONEPASSWORD_TOOLS : [])]) {
        assert.include(chromeInit?.tools ?? [], `mcp__claude-in-chrome__${tool}`);
      }
    }),
  10 * 60 * 1000,
);

const resultsOf = (messages: ReadonlyArray<SDKMessage>) =>
  JSON.stringify(messages.filter((message) => message.type === "user"));

it.live.skipIf(!PROOF_ENABLED || PROOF_LOGIN === "")(
  "an extra login keeps the same rules, and keeps its own files and Main to itself",
  () =>
    Effect.gen(function* () {
      const home = NodeOS.homedir();
      const cwd = proofFolder();
      const configDir = yield* ensureLinkedHome({ home, slug: PROOF_LOGIN });
      const identity = yield* readLoginIdentity(`${configDir}/.claude.json`);
      assert.isString(identity?.email, `sign the ${PROOF_LOGIN} login in first`);
      // The options of a ticket's main session, as Resolver starts it, but without its gate.
      const options: Options = yield* harnessQueryOptions(proofOptions(cwd), {
        token: null,
        mainSession: true,
        chrome: true,
        shell: yield* writeAgentShell({ home, dir: NodePath.join(cwd, ".agent-shell") }),
        hostEnvironment: { ...process.env },
        login: {
          configDir,
          label: PROOF_LOGIN,
          email: identity?.email ?? "",
          mcpServers: yield* ownerMcpServers(home),
        },
      });
      yield* proveOwnerRules(cwd, options);

      const read = resultsOf(
        yield* runTurn(
          `Call the Read tool exactly once with file_path ${configDir}/.claude.json. Do not use any other tool. Then stop.`,
          options,
        ),
      );
      assert.match(read, /"is_error":true/, "the deny rule did not hold in bypass mode");
      assert.notInclude(read, "oauthAccount");

      const status = resultsOf(
        yield* runTurn(
          "Run exactly this Bash command once and report its output verbatim: claude auth status --json",
          options,
        ),
      );
      assert.match(status, /loggedIn\\*":\s*false/, "an agent's own claude reached an account");

      const init = initOf(yield* runTurn("Reply with OK.", options));
      for (const tool of CHROME_TOOLS) {
        assert.isTrue(
          init?.tools.includes(`mcp__claude-in-chrome__${tool}`),
          `the login's session has no Chrome tool ${tool}`,
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  10 * 60 * 1000,
);
