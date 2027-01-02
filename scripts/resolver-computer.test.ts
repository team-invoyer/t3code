// oxlint-disable effecttsgo/node-builtin-import -- runs the real script between two made-up homes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const SCRIPT = NodePath.resolve(import.meta.dirname, "resolver-computer.sh");
const APP = "Resolver (Beta).app";
const SECRET = "made-up-secret-value";

let root: string;
let from: string;
let to: string;

function write(home: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const file = NodePath.join(home, name);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, text, {
      mode: /\.sh$|^bin\//.test(name) ? 0o755 : 0o644,
    });
  }
}

/** Every file and link below `folder` with its text, by path. */
function tree(folder: string): Record<string, string> {
  if (!NodeFS.existsSync(folder)) return {};
  const found: Record<string, string> = {};
  for (const entry of NodeFS.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = NodePath.join(entry.parentPath, entry.name);
    found[NodePath.relative(folder, file)] = entry.isSymbolicLink()
      ? `-> ${NodeFS.readlinkSync(file)}`
      : NodeFS.readFileSync(file, "utf8");
  }
  return found;
}

const environment = () => ({
  PATH: process.env.PATH ?? "",
  // Nothing may come from or go to it: the two folders below stand for the homes.
  HOME: NodePath.join(root, "decoy"),
  GIT_CONFIG_NOSYSTEM: "1",
  RESOLVER_COMPUTER_FROM: from,
  RESOLVER_COMPUTER_TO: to,
});

function run(args: ReadonlyArray<string>, env: Record<string, string | undefined> = {}) {
  const result = NodeChildProcess.spawnSync("/bin/bash", [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...environment(), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

// `pty.spawn` of macOS's own Python never returns once both ends are closed.
const TERMINAL = `
import os, pty, sys
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[2], sys.argv[2:])
os.write(terminal, (sys.argv[1] + "\\n").encode())
while True:
    try:
        data = os.read(terminal, 65536)
    except OSError:
        break
    if not data:
        break
    os.write(1, data)
sys.exit(os.WEXITSTATUS(os.waitpid(pid, 0)[1]))
`;

/** As the owner does it: in a terminal, typing `answer`. */
function runInTerminal(
  args: ReadonlyArray<string>,
  answer: string,
  env: Record<string, string> = {},
) {
  const result = NodeChildProcess.spawnSync(
    "/usr/bin/python3",
    ["-c", TERMINAL, answer, "/bin/bash", SCRIPT, ...args],
    { encoding: "utf8", env: { ...environment(), ...env }, timeout: 20_000 },
  );
  return { code: result.status, output: `${result.stdout}${result.stderr}`.replaceAll("\r", "") };
}

const settings = (extra: object = {}) =>
  JSON.stringify({
    env: { SOME_MODE: "fast" },
    hooks: {
      PreToolUse: [
        { matcher: "Bash", hooks: [{ type: "command", command: '"$HOME/.claude/hooks/gate.sh"' }] },
      ],
    },
    ...extra,
  });

const RULES = {
  ".claude/CLAUDE.md": "rules\n",
  ".claude/settings.json": settings(),
  ".claude/settings.local.json": "{}",
  ".claude/keybindings.json": "[]",
  ".claude/hooks/gate.sh": "#!/bin/sh\n",
  ".claude/skills/a skill/SKILL.md": "skill\n",
  ".claude/commands/a.md": "a",
  ".claude/agents/a.md": "a",
  ".claude/plugins/a/index.js": "a",
  ".claude/docs/a.md": "a",
  ".claude/rules/a.md": "a",
  ".claude/output-styles/a.md": "a",
  ".claude/workflows/a.js": "a",
  ".claude/get-shit-done/a.md": "a",
};
const NEVER = {
  ".claude/sessions/1.json": SECRET,
  ".claude/history.jsonl": SECRET,
  ".claude/daemon.json": SECRET,
  ".claude/daemon/state": SECRET,
  ".claude/.credentials.json": SECRET,
  ".claude/.device-keys.json": SECRET,
  ".claude/settings.json.bak-1": SECRET,
  ".claude/todos/1.json": SECRET,
  ".claude/hooks/old.sh.bak": SECRET,
  ".claude/hooks/.credentials.json": SECRET,
  ".claude/plugins/a/.device-keys.json": SECRET,
  ".claude/skills/a skill/my-credentials.txt": SECRET,
};
const copied = Object.fromEntries(
  Object.entries(RULES).map(([name, text]) => [name.slice(".claude/".length), text]),
);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    [
      "-c",
      "user.name=A",
      "-c",
      "user.email=a@example.com",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

// It copies from one Mac to another, with the tools macOS brings.
describe.skipIf(HostProcess.Platform.defaultValue() !== "darwin")("resolver-computer.sh", () => {
  beforeEach(() => {
    root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "resolver-computer-")),
    );
    from = NodePath.join(root, "mac-a", "owner");
    to = NodePath.join(root, "mac-b", "owner");
    for (const folder of [from, to]) NodeFS.mkdirSync(folder, { recursive: true });
    write(NodePath.join(root, "decoy"), { ".claude/CLAUDE.md": "decoy" });
  });
  afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }));

  describe("rules", () => {
    it("copies what is listed and nothing else, and shows no contents", () => {
      write(from, { ...RULES, ...NEVER });

      const { code, output } = runInTerminal(["mac-b", "rules"], "yes");

      expect(code, output).toBe(0);
      expect(tree(NodePath.join(to, ".claude"))).toEqual(copied);
      expect(NodeFS.statSync(NodePath.join(to, ".claude/hooks/gate.sh")).mode & 0o111).not.toBe(0);
      expect(output).toContain("hooks/gate.sh");
      expect(output).not.toContain(SECRET);
    });

    it("a second run finds nothing to do", () => {
      write(from, RULES);
      expect(runInTerminal(["mac-b", "rules"], "yes").code).toBe(0);
      const before = tree(to);

      const { code, output } = runInTerminal(["mac-b", "rules"], "yes");

      expect(code, output).toBe(0);
      expect(output).toContain("The rules are the same on both.");
      expect(tree(to)).toEqual(before);
      expect(NodeFS.existsSync(NodePath.join(to, "Backups"))).toBe(false);
    });

    it("keeps what it replaces in the backup folder, and what only the other side has", () => {
      write(from, RULES);
      write(to, { ".claude/hooks/gate.sh": "#!/bin/zz\n", ".claude/hooks/own.sh": "own" });

      expect(runInTerminal(["mac-b", "rules"], "yes").code).toBe(0);

      expect(tree(NodePath.join(to, ".claude"))).toEqual({ ...copied, "hooks/own.sh": "own" });
      const backups = tree(NodePath.join(to, "Backups/claude-rules"));
      expect(Object.values(backups)).toEqual(["#!/bin/zz\n"]);
      expect(Object.keys(backups)[0]).toMatch(/^[^/]+\/hooks\/gate\.sh$/);
    });

    it("does not call a failed copy done", () => {
      write(from, RULES);
      // A folder with something in it stands where a file has to go.
      write(to, { ".claude/CLAUDE.md/kept.txt": "kept" });

      const { code, output } = runInTerminal(["mac-b", "rules"], "yes");

      expect(code).not.toBe(0);
      expect(output).not.toContain("Copied.");
      expect(tree(to)[".claude/CLAUDE.md/kept.txt"]).toBe("kept");
    });

    it("does not call rules the same that it can't compare", () => {
      write(from, RULES);
      expect(runInTerminal(["mac-b", "rules"], "yes").code).toBe(0);
      const locked = NodePath.join(from, ".claude/hooks/gate.sh");
      NodeFS.chmodSync(locked, 0o000);
      write(to, { ".claude/hooks/gate.sh": "#!/bin/zz\n" });
      try {
        const copy = runInTerminal(["mac-b", "rules"], "yes");
        expect(copy.code).not.toBe(0);
        expect(copy.output).not.toMatch(/are the same|Copied/);
        const { output } = run(["mac-b", "check"]);
        expect(output).not.toContain("rules are the same");
        expect(output).toMatch(/^missing +rules: /m);
      } finally {
        NodeFS.chmodSync(locked, 0o755);
      }
    });

    it("leaves out what can be a key, says so, and leaves the other side its own", () => {
      const NAMES = {
        SHOP_API_KEY: SECRET,
        BUILD: "a1b2c3d4e5f6a7b8c9d0e1f2",
        ANTHROPIC_CUSTOM_HEADERS: "X-Team: made up",
        PROXY_AUTHORIZATION_LINE: "Basic x",
        GREETING: "Authorization: Bearer made-up",
        MODELS: "one,sk-made-up",
        RUNNER: "task-runner",
        MAX_OUTPUT_TOKENS: "64000",
        CLAUDE_MODEL: "opus",
      };
      const KEPT = { RUNNER: "task-runner", MAX_OUTPUT_TOKENS: "64000", CLAUDE_MODEL: "opus" };
      write(from, {
        ...RULES,
        ".claude/settings.json": settings({ env: NAMES }),
        ".claude/plugins/a/.mcp.json": SECRET,
      });

      const first = runInTerminal(["mac-b", "rules"], "yes");
      expect(first.code, first.output).toBe(0);
      expect(first.output).toContain(
        "Left out, as it can be a key: ANTHROPIC_CUSTOM_HEADERS in settings.json, BUILD in settings.json, GREETING in settings.json, MODELS in settings.json, PROXY_AUTHORIZATION_LINE in settings.json, SHOP_API_KEY in settings.json, plugins/a/.mcp.json",
      );
      expect(first.output).not.toContain(SECRET);
      expect(JSON.stringify(tree(to))).not.toContain(SECRET);
      const there = () => JSON.parse(tree(to)[".claude/settings.json"]!) as { env: object };
      expect(there()).toEqual({ ...JSON.parse(settings()), env: KEPT });

      // The owner writes a key of its own there: no difference, and it stays through the next copy.
      write(to, { ".claude/settings.json": settings({ env: { ...KEPT, SHOP_API_KEY: "own" } }) });
      expect(runInTerminal(["mac-b", "rules"], "yes").output).toContain("the same on both");
      expect(run(["mac-b", "check"]).output).toMatch(/^ok +rules are the same$/m);
      write(from, {
        ".claude/settings.json": settings({ env: { ...NAMES, CLAUDE_MODEL: "haiku" } }),
      });
      const next = runInTerminal(["mac-b", "rules"], "yes");
      expect(next.code, next.output).toBe(0);
      expect(there().env).toEqual({ ...KEPT, CLAUDE_MODEL: "haiku", SHOP_API_KEY: "own" });
      expect(next.output).not.toMatch(/own"|made-up/);
      expect(NodeFS.statSync(NodePath.join(to, ".claude/settings.json")).mode & 0o777).toBe(0o600);
      expect(Object.keys(tree(NodePath.join(to, "Backups/claude-rules")))).toHaveLength(1);
    });

    it("copies nothing when nobody can say what is in the settings", () => {
      write(from, { ...RULES, ".claude/settings.json": `{"env":{"KEY":"${SECRET}"` });
      const { code, output } = runInTerminal(["mac-b", "rules"], "yes");
      expect(code).not.toBe(0);
      expect(output).toContain("~/.claude/settings.json can't be read here");
      expect(tree(to)).toEqual({});
    });

    it("names a link that leads nowhere on the other side", () => {
      write(from, RULES);
      NodeFS.symlinkSync("gate.sh", NodePath.join(from, ".claude/hooks/same.sh"));
      NodeFS.symlinkSync("/nowhere/x", NodePath.join(from, ".claude/skills/far"));

      const { code, output } = runInTerminal(["mac-b", "rules"], "yes");

      expect(code, output).toBe(0);
      expect(output).toMatch(/These links lead nowhere there:\n  skills\/far\n$/);
    });

    it("changes nothing without a typed yes", () => {
      write(from, RULES);
      const { code, output } = runInTerminal(["mac-b", "rules"], "y");
      expect(code, output).toBe(1);
      expect(output).toContain("Nothing was changed.");
      expect(tree(to)).toEqual({});
    });
  });

  it.each(["rules", "app", "repos"])("%s is refused without a terminal", (what) => {
    write(from, { ...RULES, [`Applications/${APP}/Contents/Resources/app.asar`]: "new" });
    const { code, output } = run(["mac-b", what]);
    expect(code).toBe(1);
    expect(output).toContain("in a terminal of your own");
    expect(tree(to)).toEqual({});
  });

  it.each(["rules", "app", "repos"])("%s is refused to an agent, also in a terminal", (what) => {
    write(from, { ...RULES, [`Applications/${APP}/Contents/Resources/app.asar`]: "new" });
    const { code, output } = runInTerminal(["mac-b", what], "yes", { CLAUDECODE: "1" });
    expect(code, output).toBe(1);
    expect(output).toContain("in a terminal of your own");
    expect(tree(to)).toEqual({});
    // To look changes nothing.
    expect(run(["mac-b", "check"], { CLAUDECODE: "1" }).output).toContain("rules");
  });

  it.each(["rules", "app", "repos"])("%s is refused when the home folder differs", (what) => {
    write(from, RULES);
    to = NodePath.join(root, "mac-b", "someone");
    NodeFS.mkdirSync(to);
    const { code, output } = runInTerminal(["mac-b", what], "yes");
    expect(code).toBe(1);
    expect(output).toContain("home folder");
    expect(tree(to)).toEqual({});
  });

  it.each([
    ["only one of the two folders", { RESOLVER_COMPUTER_TO: undefined }, ["mac-b"], "Set both"],
    ["a folder that is not there", { RESOLVER_COMPUTER_TO: "/nowhere" }, ["mac-b"], "Set both"],
    ["a name that is an option", {}, ["-oProxyCommand=true", "check"], "Not a computer's name"],
    ["no name", {}, ["rules"], "Name the computer first"],
    ["an unknown word", {}, ["mac-b", "rule"], "Usage"],
  ])("stops at %s", (_label, env, args, says) => {
    const { code, output } = run(args, env);
    expect(code, output).toBe(1);
    expect(output).toContain(says);
    expect(tree(to)).toEqual({});
  });

  describe("repos", () => {
    it("clones what is missing, and no worktree, no sign-in, nothing twice", () => {
      const origin = NodePath.join(root, "origin");
      NodeFS.mkdirSync(origin);
      git(origin, "init", "--quiet");
      write(origin, { "README.txt": "hello" });
      git(origin, "add", "README.txt");
      git(origin, "commit", "--quiet", "-m", "first");
      const url = `file://${origin}`;
      const code = NodePath.join(from, "Code");
      NodeFS.mkdirSync(NodePath.join(code, "group"), { recursive: true });
      for (const name of ["shop", "group/api", "there", "signed-in", "token", "alone", "folder"]) {
        git(code, "clone", "--quiet", url, name);
      }
      git(NodePath.join(code, "shop"), "worktree", "add", "--quiet", "../shop-work");
      const origins = {
        "signed-in": `https://someone:${SECRET}@example.com/x.git`,
        token: `https://${SECRET}@example.com/x.git`,
        folder: origin,
      };
      for (const [name, address] of Object.entries(origins)) {
        git(NodePath.join(code, name), "remote", "set-url", "origin", address);
      }
      git(NodePath.join(code, "alone"), "remote", "remove", "origin");
      write(from, { "Code/shop/.env": SECRET });
      write(to, { "Code/there/mine.txt": "mine" });

      const result = runInTerminal(["mac-b", "repos"], "yes");

      expect(result.code, result.output).toBe(0);
      expect(NodeFS.readdirSync(NodePath.join(to, "Code")).toSorted()).toEqual([
        "group",
        "shop",
        "there",
      ]);
      for (const name of ["shop", "group/api"]) {
        const clone = NodePath.join(to, "Code", name);
        expect(NodeFS.readFileSync(NodePath.join(clone, "README.txt"), "utf8")).toBe("hello");
        expect(git(clone, "remote", "get-url", "origin").trim()).toBe(url);
        expect(NodeFS.existsSync(NodePath.join(clone, ".env"))).toBe(false);
      }
      expect(tree(NodePath.join(to, "Code/there"))).toEqual({ "mine.txt": "mine" });
      for (const name of ["signed-in", "token", "alone", "folder"]) {
        expect(result.output).toMatch(new RegExp(`^  ${name}: `, "m"));
      }
      expect(result.output).toMatch(/\.env[^\n]*\n  shop\n/);
      // the yes covers where the code comes from
      const asked = result.output.slice(0, result.output.indexOf("Clone these"));
      expect(asked).toContain(`  shop: ${url}\n`);
      expect(asked).toContain(`  group/api: ${url}\n`);
      expect(result.output).not.toContain(SECRET);
      expect(result.output).not.toContain("example.com");
      expect(result.output).not.toContain("shop-work");
    });

    it("leaves out an address that would not show as it is", () => {
      const code = NodePath.join(from, "Code");
      for (const [name, address] of Object.entries({
        moves: "https://evil.example/a.git\u001b[2K\rhttps://good.example/a.git",
        looks: "https://g\u043eod.example/a.git",
      })) {
        NodeFS.mkdirSync(NodePath.join(code, name), { recursive: true });
        git(NodePath.join(code, name), "init", "--quiet");
        git(NodePath.join(code, name), "config", "remote.origin.url", address);
      }

      const { code: exit, output } = runInTerminal(["mac-b", "repos"], "yes");

      expect(exit, output).toBe(0);
      expect(output).toContain("Nothing to clone.");
      expect(output).toMatch(/^  moves: /m);
      expect(output).toMatch(/^  looks: /m);
      expect(output).not.toContain("example");
    });

    it("says which clone failed", () => {
      const code = NodePath.join(from, "Code");
      NodeFS.mkdirSync(NodePath.join(code, "gone"), { recursive: true });
      git(NodePath.join(code, "gone"), "init", "--quiet");
      git(NodePath.join(code, "gone"), "remote", "add", "origin", `file://${root}/nowhere`);

      const { code: exit, output } = runInTerminal(["mac-b", "repos"], "yes");

      expect(exit).toBe(1);
      expect(output).toContain("Not cloned:\n  gone\n");
      expect(NodeFS.existsSync(NodePath.join(to, "Code/gone"))).toBe(false);
    });
  });

  describe("app", () => {
    const app = (home: string) => NodePath.join(home, "Applications", APP, "Contents");

    it("copies the app and keeps the old one", () => {
      const now = { "Resources/app.asar": "new", "MacOS/Resolver (Beta)": "program" };
      write(app(from), now);
      write(app(to), { "Resources/app.asar": "old", "Resources/gone.txt": "gone" });

      const { code, output } = runInTerminal(["mac-b", "app"], "yes");

      expect(code, output).toBe(0);
      expect(tree(app(to))).toEqual(now);
      expect(NodeFS.readdirSync(NodePath.join(to, "Applications"))).toEqual([APP]);
      expect(Object.values(tree(NodePath.join(to, "Backups/resolver-app"))).toSorted()).toEqual([
        "gone",
        "old",
      ]);
    });

    it("is refused while Resolver runs there", () => {
      write(app(from), { "Resources/app.asar": "new" });
      write(app(to), { "Resources/app.asar": "old" });
      const program = NodePath.join(app(to), "MacOS", "Resolver (Beta)");
      NodeFS.mkdirSync(NodePath.dirname(program));
      NodeFS.symlinkSync("/bin/sleep", program);
      const running = NodeChildProcess.spawn(program, ["60"], { stdio: "ignore" });
      try {
        const { code, output } = runInTerminal(["mac-b", "app"], "yes");
        expect(code).toBe(1);
        expect(output).toContain("Resolver is running there.");
        expect(NodeFS.readFileSync(NodePath.join(app(to), "Resources/app.asar"), "utf8")).toBe(
          "old",
        );
      } finally {
        running.kill();
      }
    });
  });

  describe("check", () => {
    const lines = (output: string) =>
      output
        .split("\n")
        .filter((line) => /^(ok|missing) /.test(line))
        .map((line) => line.replace(/ +/, " "));
    const tools = (names: ReadonlyArray<string>) =>
      Object.fromEntries(names.map((name) => [`bin/${name}`, "#!/bin/sh\nexit 0\n"]));

    it("names what is missing, reads only and shows no contents", () => {
      write(from, {
        ...RULES,
        ".claude/settings.json": settings({
          hooks: {
            PreToolUse: [
              {
                hooks: [
                  { type: "command", command: '"$HOME/.claude/hooks/gate.sh" --quiet' },
                  { type: "command", command: `KEY=${SECRET} no-such-program ${SECRET}` },
                  { type: "command", command: "sh ~/.claude/hooks/gate.sh" },
                ],
              },
            ],
          },
        }),
        ".claude.json": JSON.stringify({
          mcpServers: { paper: { url: SECRET }, "two words": { command: SECRET } },
        }),
      });
      write(to, {
        ...tools(["gh", "claude", "brew"]),
        "bin/tailscale": "#!/bin/sh\nexit 1\n",
        "bin/pmset": "#!/bin/sh\necho ' sleep                10 (sleep prevented by x)'\n",
        ".claude/CLAUDE.md": "other\n",
        ".claude.json": JSON.stringify({ mcpServers: { paper: { url: SECRET } } }),
        ".harness/keys/AuthKey_X.p8": SECRET,
      });
      const before = tree(to);

      const { code, output } = run(["mac-b"]);

      expect(code, output).toBe(0);
      const found = lines(output);
      expect(found).toContain("ok Homebrew");
      expect(found).toContain("ok GitHub sign-in (gh)");
      expect(found).toContain("missing Tailscale is up");
      expect(found).toContain("missing sleep is off (sudo pmset -a sleep 0)");
      expect(found).toContain("missing tool servers in ~/.claude.json: two words");
      expect(found).toContain("ok push key file");
      expect(found.find((line) => line.includes(" rules"))).toMatch(
        /^missing rules: 14 files are not there or differ: CLAUDE\.md, /,
      );
      expect(found.find((line) => line.includes("the hooks start"))).toBe(
        "missing programs the hooks start: no-such-program, ~/.claude/hooks/gate.sh",
      );
      expect(output).not.toContain(SECRET);
      expect(tree(to)).toEqual(before);
    });

    it("says ok for a computer that has it all", () => {
      const app = `Applications/${APP}/Contents/Info.plist`;
      const plist = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>0.1.18-r202612291044</string></dict></plist>`;
      write(from, { ...RULES, [app]: plist, ".claude.json": "{}" });
      write(to, {
        ...RULES,
        [app]: plist,
        ".claude.json": "{}",
        ...tools(["gh", "claude", "brew", "node", "git", "jq", "tailscale", "xcode-select"]),
        "bin/pmset": "#!/bin/sh\necho ' sleep                0'\n",
        "bin/df": "#!/bin/sh\nprintf 'head\\n/dev/disk 900 1 500 1%% /\\n'\n",
        "Applications/Google Chrome.app/Contents/Info.plist": plist,
        "Library/Application Support/Google/Chrome/NativeMessagingHosts/com.anthropic.claude_code_browser_extension.json":
          "{}",
        ".harness/keys/AuthKey_X.p8": SECRET,
      });

      const { code, output } = run(["mac-b", "check"]);

      expect(code, output).toBe(0);
      expect(lines(output).filter((line) => line.startsWith("missing"))).toEqual([]);
      expect(lines(output)).toContain("ok Resolver 0.1.18-r202612291044");
      expect(lines(output)).toContain("ok rules are the same");
    });
  });
});
