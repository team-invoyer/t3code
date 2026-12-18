// Port of Harness `crates/ic-core/src/gate.rs`: which servers a shell command reaches, and why a
// command must go to the owner even on a trusted host. Keep it in step with the Rust original.

export interface GateHit {
  readonly tool: string;
  /** `null`: a server the matcher cannot name, never equal to one the owner allowed. */
  readonly host: string | null;
}

// `undefined`: local, no hit. `null`: a server that cannot be named. A string: that server.
type Reach = string | null | undefined;

const MAX_DEPTH = 32;
const MAX_WRAPPED = 256;
const LOCAL = ["localhost", "127.0.0.1", "::1"];
const KEYWORDS = ["if", "then", "else", "elif", "do", "while", "until", "!", "{"];
const DECLARATIONS = ["export", "declare", "typeset", "readonly", "local"];
const SHELLS = ["bash", "sh", "zsh", "dash", "ksh", "fish", "csh", "tcsh"];
const WRAPPERS = [
  "sudo",
  "doas",
  "env",
  "nohup",
  "time",
  "exec",
  "command",
  "builtin",
  "nice",
  "ionice",
  "timeout",
  "gtimeout",
  "caffeinate",
  "xargs",
  "find",
  "stdbuf",
  "setsid",
  "watch",
  "sshpass",
  "npx",
  "bunx",
  "npm",
  "pnpm",
  "yarn",
  "php",
  "composer",
  "bundle",
  "arch",
  "flock",
  "parallel",
  "script",
  "unbuffer",
  "chronic",
  "strace",
  "dtruss",
  "torsocks",
  "noglob",
  "nocorrect",
  "-",
];
const RUNNERS = ["npx", "bunx", "npm", "pnpm", "yarn", "composer", "bundle", "php"];
const INTERPRETERS = [
  "perl",
  "ruby",
  "node",
  "nodejs",
  "bun",
  "deno",
  "lua",
  "osascript",
  "awk",
  "gawk",
];
const CLOUD_TOOLS = [
  "aws",
  "gcloud",
  "az",
  "doctl",
  "heroku",
  "fly",
  "flyctl",
  "vercel",
  "netlify",
  "wrangler",
  "railway",
  "cap",
  "ansible",
  "ansible-playbook",
  "ansible-pull",
  "kubectl",
  "helm",
  "k9s",
];
const REMOTE_WORDS = [
  "ssh",
  "autossh",
  "scp",
  "sftp",
  "rsync",
  "mosh",
  "ssh-copy-id",
  "kubectl",
  "helm",
  "nc",
  "ncat",
  "telnet",
  "lftp",
  "forge",
  "envoy",
  "vapor",
  "terraform",
  "pulumi",
  "ansible",
  "ansible-playbook",
  "aws",
  "gcloud",
  "doctl",
  "heroku",
  "flyctl",
  "vercel",
  "netlify",
  "wrangler",
  "railway",
];
const GIT_REMOTE_COMMANDS = ["push", "fetch", "pull", "clone", "ls-remote"];
const GIT_VALUE_OPTIONS = [
  "-o",
  "--push-option",
  "--upload-pack",
  "--receive-pack",
  "--exec",
  "--repo",
  "-b",
  "--branch",
  "--depth",
  "-j",
  "--jobs",
  "--filter",
  "--server-option",
  "--template",
  "--reference",
  "--reference-if-able",
  "--separate-git-dir",
  "-c",
  "--config",
  "--origin",
  "--shallow-since",
  "--shallow-exclude",
];
const WEB_VALUE_OPTIONS = [
  "-X",
  "-d",
  "-F",
  "-T",
  "-H",
  "-o",
  "-u",
  "-A",
  "-e",
  "-b",
  "-c",
  "-m",
  "-w",
  "-x",
  "-K",
  "-E",
  "-t",
  "-z",
  "-r",
  "-D",
  "-C",
  "--request",
  "--data",
  "--data-binary",
  "--data-raw",
  "--data-urlencode",
  "--form",
  "--upload-file",
  "--header",
  "--output",
  "--user",
  "--user-agent",
  "--referer",
  "--json",
];
const POSTGRES_CLIENTS = [
  "psql",
  "pg_dump",
  "pg_dumpall",
  "pg_restore",
  "pg_isready",
  "pgbench",
  "pgcli",
  "createdb",
  "dropdb",
  "createuser",
  "dropuser",
  "vacuumdb",
  "reindexdb",
  "clusterdb",
];
const OTHER_CLIENTS = [
  "mysql",
  "mysqldump",
  "mysqladmin",
  "mysqlimport",
  "mysqlshow",
  "mysqlcheck",
  "mysqlpump",
  "mysqlsh",
  "mycli",
  "mariadb",
  "mariadb-dump",
  "mariadb-admin",
  "mariadb-import",
  "mariadb-show",
  "mariadb-check",
  "redis-cli",
  "redis-benchmark",
  "valkey-cli",
  "mongosh",
  "mongo",
  "mongodump",
  "mongorestore",
  "mongoexport",
  "mongoimport",
];
const DATABASE_VARIABLES = [
  "PGHOST",
  "PGHOSTADDR",
  "PGSERVICE",
  "MYSQL_HOST",
  "DB_HOST",
  "DB_URL",
  "DATABASE_URL",
  "REDIS_HOST",
  "REDIS_URL",
  "MONGODB_URI",
];
// Per tool: letters of options without a value, letters of options with a value. `-o` only with a safe key.
const SAFE_OPTIONS: ReadonlyArray<readonly [string, string, string]> = [
  ["ssh", "46qvTtnCx", "pli"],
  ["autossh", "46qvTtnCxf", "pliM"],
  ["ssh-copy-id", "nf", "pi"],
  ["scp", "346BCpqrv", "Pi"],
  ["sftp", "46Cqrv", "Pi"],
];
const SAFE_OPTION_KEYS = [
  "stricthostkeychecking",
  "batchmode",
  "connecttimeout",
  "serveraliveinterval",
  "serveralivecountmax",
  "loglevel",
  "connectionattempts",
  "identitiesonly",
  "port",
  "user",
];
const REDIRECT_VARIABLES = ["RSYNC_RSH", "RSYNC_CONNECT_PROG", "GIT_SSH", "GIT_SSH_COMMAND"];

interface Place {
  readonly unwrap: boolean;
  readonly strict: boolean;
  readonly first: boolean;
}

const TOP: Place = { unwrap: true, strict: true, first: true };

const isDbClient = (word: string) =>
  POSTGRES_CLIENTS.includes(word) || OTHER_CLIENTS.includes(word);
const identifier = (c: string | undefined) => c !== undefined && /^[A-Za-z0-9_]$/.test(c);
const isSpace = (c: string | undefined) => c !== undefined && /^\s$/u.test(c);
const asciiLower = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());
const lastSegment = (word: string) => word.slice(word.lastIndexOf("/") + 1);
const splitOnce = (
  text: string,
  separator: string | RegExp,
): readonly [string, string] | undefined => {
  const at = typeof separator === "string" ? text.indexOf(separator) : text.search(separator);
  if (at < 0) return undefined;
  const width = typeof separator === "string" ? separator.length : 1;
  return [text.slice(0, at), text.slice(at + width)];
};
const startsWithDash = (word: string) => word.startsWith("-");
const shortFlag = (word: string) => word.startsWith("-") && !word.startsWith("--");
const words = (text: string) => text.split(/\s+/u).filter((word) => word.length > 0);

export function gateHits(command: string): Array<GateHit> {
  const hits: Array<GateHit> = [];
  scan(resolveClients(command), 0, hits);
  return hits;
}

/** `B=/path/to/mysql; $B -h127.0.0.1 …` is read as that client, only when nothing else can have set it. */
function resolveClients(command: string): string {
  const chars = Array.from(command);
  let resolved = command;
  let at = 0;
  while (at < chars.length) {
    const previous = chars[at - 1];
    const starts = at === 0 || isSpace(previous) || [";", "&", "|", "("].includes(previous!);
    let name = "";
    for (let i = at; i < chars.length && identifier(chars[i]); i++) name += chars[i];
    if (!starts || name === "" || chars[at + name.length] !== "=") {
      at += 1;
      continue;
    }
    let value = "";
    for (let i = at + name.length + 1; i < chars.length; i++) {
      const c = chars[i]!;
      if (isSpace(c) || [";", "&", "|", ")"].includes(c)) break;
      value += c;
    }
    at += name.length + 1 + Array.from(value).length;
    const plainValue =
      value !== "" && Array.from(value).every((c) => identifier(c) || [".", "/", "-"].includes(c));
    const client = asciiLower(lastSegment(value));
    if (plainValue && isDbClient(client)) {
      const text = substitute(resolved, name, value);
      if (text !== undefined) resolved = text;
    }
  }
  return resolved;
}

function substitute(text: string, name: string, value: string): string | undefined {
  let out = "";
  let rest = text;
  let assigned = false;
  let used = false;
  for (let found = rest.indexOf(name); found >= 0; found = rest.indexOf(name)) {
    const before = rest.slice(0, found);
    const after = rest.slice(found + name.length);
    const bounded = !identifier(before.at(-1)) && !identifier(after[0]);
    let keep: string;
    let replaced: string;
    let next: string;
    if (!bounded) {
      [keep, replaced, next] = [before, name, after];
    } else if (before.endsWith("${") && after.startsWith("}") && assigned) {
      [keep, replaced, next] = [before.slice(0, -2), value, after.slice(1)];
    } else if (before.endsWith("$") && assigned) {
      [keep, replaced, next] = [before.slice(0, -1), value, after];
    } else if (after.startsWith("=") && !assigned && !before.endsWith("$")) {
      assigned = true;
      [keep, replaced, next] = [before, name, after];
    } else {
      return undefined;
    }
    used ||= bounded && replaced === value;
    out += keep + replaced;
    rest = next;
  }
  out += rest;
  return assigned && used ? out : undefined;
}

function scan(command: string, depth: number, hits: Array<GateHit>): void {
  if (depth > MAX_DEPTH) {
    // no honest command nests this deep: gate it unread
    hits.push({ tool: "nested", host: null });
    return;
  }
  const chars = Array.from(command);
  const found: Array<string> = [];
  let word: string | undefined;
  const cursor = { i: 0 };
  const flush = () => {
    if (word !== undefined) found.push(word);
    word = undefined;
  };
  while (cursor.i < chars.length) {
    const body = substitution(chars, cursor);
    if (body !== undefined) {
      scan(body, depth + 1, hits);
      // marks the word as not literal, so it is never taken for a host name
      word = `${word ?? ""}$`;
      continue;
    }
    const c = chars[cursor.i]!;
    cursor.i += 1;
    const next = chars[cursor.i];
    if (c === "\\") {
      if (next === "\n") cursor.i += 1;
      else if (next !== undefined) {
        word = `${word ?? ""}${next}`;
        cursor.i += 1;
      }
    } else if (c === "'") {
      let quoted = word ?? "";
      while (cursor.i < chars.length && chars[cursor.i] !== "'") quoted += chars[cursor.i++];
      cursor.i += 1;
      word = quoted;
    } else if (c === '"') {
      let quoted = word ?? "";
      while (cursor.i < chars.length && chars[cursor.i] !== '"') {
        const inner = substitution(chars, cursor);
        if (inner !== undefined) {
          scan(inner, depth + 1, hits);
          quoted += "$";
        } else if (chars[cursor.i] === "\\" && cursor.i + 1 < chars.length) {
          if (chars[cursor.i + 1] !== "\n") quoted += chars[cursor.i + 1];
          cursor.i += 2;
        } else {
          quoted += chars[cursor.i++];
        }
      }
      cursor.i += 1;
      word = quoted;
    } else if (c === "&" && ((word !== undefined && /[<>]$/.test(word)) || next === ">")) {
      // part of a redirection (2>&1, &>file), not a command separator
      word = `${word ?? ""}${c}`;
    } else if (c === "$" && (next === "'" || next === '"')) {
      // $'…' and $"…" are quoted strings; the quote itself is read on the next turn
    } else if ([";", "|", "&", "\n", "(", ")"].includes(c)) {
      flush();
      judge(found, depth, hits);
      found.length = 0;
    } else if (isSpace(c)) {
      flush();
    } else {
      word = `${word ?? ""}${c}`;
    }
  }
  flush();
  judge(found, depth, hits);
}

function substitution(chars: ReadonlyArray<string>, cursor: { i: number }): string | undefined {
  const backtick = chars[cursor.i] === "`";
  if (!backtick && !(chars[cursor.i] === "$" && chars[cursor.i + 1] === "(")) return undefined;
  cursor.i += backtick ? 1 : 2;
  const start = cursor.i;
  let depth = 1;
  let quote: string | null = null;
  while (cursor.i < chars.length) {
    const c = chars[cursor.i]!;
    if (quote !== null && c === quote) quote = null;
    else if ((quote === '"' || quote === null) && c === "\\") cursor.i += 1;
    else if (quote !== null) {
      // inside a quote
    } else if (backtick && c === "`") break;
    else if (!backtick && (c === "'" || c === '"')) quote = c;
    else if (!backtick && c === "(") depth += 1;
    else if (!backtick && c === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
    cursor.i += 1;
  }
  const end = Math.min(cursor.i, chars.length);
  cursor.i = end + 1;
  return chars.slice(start, end).join("");
}

function assignment(word: string): readonly [string, string] | undefined {
  const split = splitOnce(word, "=");
  if (split === undefined) return undefined;
  const [name] = split;
  return name !== "" && !/^[0-9]/.test(name) && /^[A-Za-z0-9_]+$/.test(name) ? split : undefined;
}

function judge(found: ReadonlyArray<string>, depth: number, hits: Array<GateHit>): void {
  const command: Array<string> = [];
  const hereStrings: Array<string> = [];
  for (let at = 0; at < found.length; at++) {
    const word = found[at]!;
    const operator = word.replace(/^[0-9&]*/, "");
    if (!operator.startsWith("<") && !operator.startsWith(">")) {
      command.push(word);
      continue;
    }
    const trimmed = operator.replace(/^[<>&\-|]*/, "");
    const target = trimmed === "" ? found[++at] : trimmed;
    if (operator.startsWith("<<<") && target !== undefined) hereStrings.push(target);
  }
  run(command, hereStrings, depth, TOP, hits);
}

function run(
  all: ReadonlyArray<string>,
  hereStrings: ReadonlyArray<string>,
  depth: number,
  place: Place,
  hits: Array<GateHit>,
): void {
  let rest = all;
  const byVariable: Array<string | null> = [];
  const assignedNames: Array<string> = [];
  const assignedValues: Array<string> = [];
  while (rest.length > 0) {
    const word = rest[0]!;
    const assigned = assignment(word);
    if (assigned !== undefined) {
      assignedNames.push(assigned[0]);
      assignedValues.push(assigned[1]);
      pushReach(byVariable, variableReach(assigned[0], assigned[1]));
    } else if (!KEYWORDS.includes(word)) break;
    rest = rest.slice(1);
  }
  const program = rest[0] ?? "";
  // this Mac's file system ignores case, so SSH runs ssh
  const tool = asciiLower(lastSegment(program));
  const args = rest.slice(1);
  const hosts: Array<string | null> = [];
  const proxyCommands: Array<string> = [];
  // a program that is not written out (`$s`, `{s,x}sh`, `/usr/bin/s*`) cannot be told from ssh
  const hidden = place.first && !literalProgram(program);
  if (hidden) hosts.push(null);

  if (WRAPPERS.includes(tool) && place.unwrap) {
    if (
      tool === "env" &&
      args.some((a) => a.startsWith("--split-string") || (shortFlag(a) && a.includes("S")))
    ) {
      // `env -S` splits a string into a command line of its own
      hosts.push(null);
    }
    if (
      tool === "php" &&
      place.strict &&
      namesRemoteTool([...assignedValues, ...inlineCode(tool, args)])
    ) {
      hosts.push(null);
    }
    const starts: Array<number> = [];
    for (let at = 0; at < args.length; at++) {
      if (
        tool !== "find" ||
        (at > 0 && ["-exec", "-execdir", "-ok", "-okdir"].includes(args[at - 1]!))
      ) {
        starts.push(at);
      }
    }
    if (starts.length > MAX_WRAPPED) hosts.push(null);
    const firstIndex = args.findIndex(
      (a) => !startsWithDash(a) && assignment(a) === undefined && !isDuration(a),
    );
    const runner = RUNNERS.includes(tool);
    for (const at of starts.slice(0, MAX_WRAPPED)) {
      const strict =
        !runner ||
        args.slice(0, at).every(startsWithDash) ||
        (at > 0 && ["exec", "dlx", "x", "--"].includes(args[at - 1]!));
      run(
        args.slice(at),
        hereStrings,
        depth,
        { unwrap: false, strict, first: at === firstIndex },
        hits,
      );
    }
  } else if ((tool === "function" || tool === "coproc") && place.strict) {
    hosts.push(null);
  } else if (DECLARATIONS.includes(tool)) {
    for (const a of args) {
      const assigned = assignment(a);
      if (assigned !== undefined) pushReach(byVariable, variableReach(assigned[0], assigned[1]));
    }
  } else if (SHELLS.includes(tool) || tool === "su") {
    const short = (a: string, letter: string) => shortFlag(a) && a.includes(letter);
    const flag = args.findIndex((a) => a === "--command" || short(a, "c"));
    const afterFlag = flag < 0 ? [] : args.slice(flag + 1).filter((a) => !startsWithDash(a));
    const attached = args
      .filter((a) => a.startsWith("--command="))
      .map((a) => a.slice("--command=".length));
    const scripts = [...afterFlag, ...attached, ...hereStrings];
    for (const script of scripts) scan(script, depth + 1, hits);
    const hasFile = args.some((a) => !startsWithDash(a));
    const fromStdin =
      flag < 0 && scripts.length === 0 && (!hasFile || args.some((a) => short(a, "s")));
    // the commands come through a pipe or a file this matcher does not read
    if (fromStdin && tool !== "su") hosts.push(null);
    if (flag >= 0 && scripts.every((script) => script.trim() === "") && tool !== "su")
      hosts.push(null);
    if (flag < 0 && hasFile && place.strict && namesRemoteTool(assignedValues)) hosts.push(null);
  } else if (tool === "eval") {
    scan(args.join(" "), depth + 1, hits);
  } else if (tool === "trap") {
    const action = args.find((a) => !startsWithDash(a));
    if (action !== undefined) scan(action, depth + 1, hits);
  } else if (["ssh", "autossh", "ssh-copy-id", "mosh", "scp", "sftp"].includes(tool)) {
    const valueFlags =
      tool === "ssh"
        ? "BbcDEeFIiJLlmOoPpQRSWw"
        : tool === "autossh"
          ? "BbcDEeFIiJLlMmOoPpQRSWw"
          : tool === "ssh-copy-id"
            ? "iopFt"
            : tool === "mosh"
              ? "p"
              : tool === "scp"
                ? "cDFiJloPSX"
                : "BbcDFiJloPRSsX";
    const [positional, values] = options(args, valueFlags);
    if (tool === "scp") {
      hosts.push(...positional.filter(isRemote).map((a) => remoteHost(a, true)));
    } else if (positional[0] !== undefined) {
      hosts.push(remoteHost(positional[0], tool === "sftp"));
    }
    if (hosts.length === 0 || !remoteOptionsSafe(tool, args)) hosts.push(null);
    for (const [flag, value] of values) {
      const split = splitOnce(value, /[= ]/);
      const [key, setting] = split ?? [value, ""];
      let jumps: string;
      if (flag === "J") jumps = value;
      else if (flag === "o" && asciiLower(key) === "proxyjump") jumps = setting.trim();
      else if (flag === "o" && asciiLower(key) === "proxycommand") {
        proxyCommands.push(setting);
        continue;
      } else continue;
      if (asciiLower(jumps) !== "none")
        hosts.push(...jumps.split(",").map((jump) => remoteHost(jump, true)));
    }
  } else if (tool === "rsync") {
    let isPattern = false;
    let remoteShellNext = false;
    for (const arg of args) {
      if (remoteShellNext) {
        remoteShellNext = false;
        if (!remoteShellSafe(arg)) hosts.push(null);
        continue;
      }
      const wasPattern = isPattern;
      if (!wasPattern && !startsWithDash(arg) && isRemote(arg)) hosts.push(remoteHost(arg, true));
      // the value of a filter option is a pattern, never a remote side
      isPattern = ["--exclude", "--include", "--filter", "-f"].includes(arg);
      // `-e` / `--rsh` name the program that reaches the server: only plain ssh with safe options is read
      if (arg.startsWith("--rsh=")) {
        if (!remoteShellSafe(arg.slice("--rsh=".length))) hosts.push(null);
      } else if (arg === "--rsh") {
        remoteShellNext = true;
      } else if (shortFlag(arg) && arg.includes("e")) {
        const value = arg.slice(arg.indexOf("e") + 1);
        if (value === "") remoteShellNext = true;
        else if (!remoteShellSafe(value)) hosts.push(null);
      }
    }
  } else if (["forge", "envoy", "dep", "vapor"].includes(tool)) {
    hosts.push(null);
  } else if (tool === "git" && place.strict) {
    gitReach(args, hosts);
  } else if ((tool === "docker" || tool === "podman") && place.strict) {
    dockerReach(args, hosts);
  } else if (["curl", "wget", "http", "https", "xh", "xhs"].includes(tool) && place.strict) {
    hosts.push(...webUpload(tool, args));
  } else if (["nc", "ncat", "netcat", "telnet", "ftp", "lftp"].includes(tool) && place.strict) {
    hosts.push(...rawNetwork(tool, args));
  } else if ((tool === "terraform" || tool === "tofu") && place.strict) {
    const sub = args.find((a) => !startsWithDash(a));
    if (sub !== undefined && ["apply", "destroy", "import"].includes(sub)) hosts.push(null);
  } else if (tool === "pulumi" && place.strict) {
    const sub = args.find((a) => !startsWithDash(a));
    if (sub !== undefined && ["up", "destroy", "refresh", "import", "cancel"].includes(sub))
      hosts.push(null);
  } else if (CLOUD_TOOLS.includes(tool) && place.strict) {
    if (!onlyPrintsInformation(args)) hosts.push(null);
  } else if (isDbClient(tool)) {
    // the client uses the last server named; any one that is not local makes the command a hit
    const [found, named] = databaseReach(tool, args);
    byVariable.push(...found);
    const postgres = POSTGRES_CLIENTS.includes(tool);
    const declared = assignedNames.some((name) =>
      postgres
        ? ["PGHOST", "PGHOSTADDR"].includes(name)
        : name === "MYSQL_HOST" && (tool.startsWith("my") || tool.startsWith("mariadb")),
    );
    if (byVariable.length > 0) hosts.push(byVariable.pop()!);
    // the server then comes from a file or a default this matcher does not read
    else if (!(named || declared || onlyPrintsInformation(args))) hosts.push(null);
    byVariable.length = 0;
  } else if (place.strict && runsScript(tool, program)) {
    // a script or an interpreter: only what the line itself shows is judged
    if (namesRemoteTool([...assignedValues, ...inlineCode(tool, args)])) hosts.push(null);
  }

  for (const host of hosts) addHit(hits, { tool: hidden ? "unread command" : tool, host });
  // a database variable set for anything but a client: what runs behind it is not read here
  for (const host of byVariable) addHit(hits, { tool: "env", host });
  for (const proxy of proxyCommands) scan(proxy, depth + 1, hits);
}

function addHit(hits: Array<GateHit>, hit: GateHit) {
  if (!hits.some((known) => known.tool === hit.tool && known.host === hit.host)) hits.push(hit);
}

function pushReach(into: Array<string | null>, reach: Reach) {
  if (reach !== undefined) into.push(reach);
}

function safeOption(setting: string): boolean {
  const key = asciiLower(setting.trim().split(/[= \t]/)[0] ?? "");
  return SAFE_OPTION_KEYS.includes(key);
}

/** Reads a remote tool's options the way OpenSSH does: the command starts at the first word after the host. */
function remoteOptionsSafe(tool: string, args: ReadonlyArray<string>): boolean {
  const safe = SAFE_OPTIONS.find(([name]) => name === tool);
  if (safe === undefined) return args.every((arg) => !startsWithDash(arg));
  const [, plain, valued] = safe;
  const readsCommand = tool.includes("ssh") && tool !== "ssh-copy-id";
  let i = 0;
  let hostSeen = false;
  while (i < args.length) {
    const arg = args[i]!;
    i += 1;
    if (arg === "--") return true;
    if (arg.length < 2 || !arg.startsWith("-")) {
      if (readsCommand) {
        if (hostSeen) return true;
        hostSeen = true;
      }
      continue;
    }
    const cluster = Array.from(arg.slice(1));
    for (let at = 0; at < cluster.length; at++) {
      const flag = cluster[at]!;
      const attached = cluster.slice(at + 1).join("");
      if (flag === "o") {
        const setting = attached === "" ? (args[i] ?? "") : attached;
        if (attached === "") i += 1;
        if (!safeOption(setting)) return false;
        break;
      } else if (valued.includes(flag)) {
        if (attached === "") i += 1;
        break;
      } else if (!plain.includes(flag)) {
        return false;
      }
    }
  }
  return true;
}

/** The value of rsync's `-e`: plain `ssh`, with options from the safe list only. */
function remoteShellSafe(value: string): boolean {
  const parts = words(value);
  return parts[0] === "ssh" && remoteOptionsSafe("ssh", parts.slice(1));
}

const isLocal = (host: string) => LOCAL.some((local) => asciiLower(local) === asciiLower(host));

function reach(value: string): Reach {
  const split = splitOnce(value, "://");
  if (split !== undefined) {
    const rest = split[1];
    const authority = rest.split(/[/?]/)[0] ?? "";
    if (authority.slice(authority.lastIndexOf("@") + 1) === "") {
      // an address without a host is local, unless a parameter names one
      return rest.includes("host=") ? null : undefined;
    }
    const host = remoteHost(value, true);
    return host !== null && isLocal(host) ? undefined : host;
  }
  // a path is a local socket
  const local = value === "" || value.startsWith("/") || isLocal(value);
  return local ? undefined : plainHost(value);
}

function variableReach(name: string, value: string): Reach {
  if (name === "PGSERVICE" || name === "DOCKER_CONTEXT") return null;
  if (REDIRECT_VARIABLES.includes(name)) return null;
  if (DATABASE_VARIABLES.includes(name) || name === "DOCKER_HOST") return reach(value);
  return undefined;
}

/** Only a flag in the first place counts: one that is another option's value does not make the command harmless. */
const onlyPrintsInformation = (args: ReadonlyArray<string>) =>
  args[0] !== undefined && ["--version", "-V", "--help", "-?"].includes(args[0]);

function literalProgram(program: string): boolean {
  return (
    ["[", "[[", "]", "]]", "{", "}", "{}", "*", "?"].includes(program) || !/[$`*?[{}]/.test(program)
  );
}

function isDuration(word: string): boolean {
  const digits = word.replace(/[smhd]+$/, "");
  return digits !== "" && /^[0-9.]+$/.test(digits);
}

/** Whether any of the texts has a word that names a tool that reaches a server. */
function namesRemoteTool(texts: ReadonlyArray<string>): boolean {
  return texts
    .flatMap((text) => text.split(/[^A-Za-z0-9_.-]/))
    .map((word) => asciiLower(word.replace(/^[.-]+|[.-]+$/g, "")))
    .some((word) => REMOTE_WORDS.includes(word) || isDbClient(word));
}

function runsScript(tool: string, program: string): boolean {
  return (
    INTERPRETERS.includes(tool) ||
    tool.startsWith("python") ||
    tool === "source" ||
    tool === "." ||
    program.startsWith(".") ||
    program.startsWith("~")
  );
}

/** The code an interpreter is given on its command line (`python -c`, `perl -e`, `node -e`, `php -r`, awk). */
function inlineCode(tool: string, args: ReadonlyArray<string>): Array<string> {
  if (tool === "awk" || tool === "gawk") return [...args];
  const letters = tool.startsWith("python")
    ? "c"
    : tool === "perl"
      ? "eE"
      : ["ruby", "lua", "osascript"].includes(tool)
        ? "e"
        : ["node", "nodejs", "bun", "deno"].includes(tool)
          ? "ep"
          : tool === "php"
            ? "r"
            : "";
  const code: Array<string> = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    const last = arg.at(-1);
    const short = shortFlag(arg) && arg.length > 1 && last !== undefined && letters.includes(last);
    if (short || ["--eval", "--print", "--command"].includes(arg)) {
      const next = args[++at];
      if (next !== undefined) code.push(next);
    } else if (arg.startsWith("--eval=")) {
      code.push(arg.slice("--eval=".length));
    }
  }
  return code;
}

/** The servers `git` reaches by itself: push, fetch, pull, clone, ls-remote, and settings that change how it connects. */
function gitReach(args: ReadonlyArray<string>, hosts: Array<string | null>): void {
  const connects = (setting: string) => {
    const lower = asciiLower(setting);
    return lower.includes("core.sshcommand") || lower.includes("core.gitproxy");
  };
  let at = 0;
  let subcommand: string | undefined;
  while (at < args.length) {
    const arg = args[at]!;
    at += 1;
    if (arg === "-c") {
      if (args[at] !== undefined && connects(args[at]!)) hosts.push(null);
      at += 1;
    } else if (
      [
        "-C",
        "--git-dir",
        "--work-tree",
        "--namespace",
        "--super-prefix",
        "--exec-path",
        "--config-env",
      ].includes(arg)
    ) {
      at += 1;
    } else if (arg.startsWith("--config-env=") && connects(arg)) {
      hosts.push(null);
    } else if (startsWithDash(arg)) {
      // an option of git itself
    } else {
      subcommand = arg;
      break;
    }
  }
  if (subcommand === undefined || !GIT_REMOTE_COMMANDS.includes(subcommand)) return;
  const rest = args.slice(at);
  if (rest.some((arg) => ["--all", "--multiple", "--mirror"].includes(arg))) {
    hosts.push(null);
    return;
  }
  let repository: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (GIT_VALUE_OPTIONS.includes(arg)) i += 1;
    else if (!startsWithDash(arg)) {
      repository = arg;
      break;
    }
  }
  if (repository === undefined) {
    // the default remote of the checkout
    if (subcommand !== "clone") hosts.push("origin");
  } else if (repository.includes("://")) {
    pushReach(hosts, reach(repository));
  } else if (/^[/.~]/.test(repository)) {
    // a local path
  } else if (isRemote(repository)) {
    const host = remoteHost(repository, true);
    if (!(host !== null && isLocal(host))) hosts.push(host);
  } else {
    hosts.push(plainHost(repository));
  }
}

/** `docker -H ssh://…`, `--host`, `--context` and `docker context use` name another server. */
function dockerReach(args: ReadonlyArray<string>, hosts: Array<string | null>): void {
  let at = 0;
  while (at < args.length) {
    const arg = args[at]!;
    at += 1;
    if (arg === "-H" || arg === "--host") {
      if (args[at] !== undefined) pushReach(hosts, reach(args[at]!));
      at += 1;
    } else if (arg === "--context") {
      hosts.push(null);
      at += 1;
    } else if (arg.startsWith("--context=")) hosts.push(null);
    else if (arg.startsWith("--host=")) pushReach(hosts, reach(arg.slice("--host=".length)));
    else if (arg.startsWith("-H") && !arg.startsWith("--")) pushReach(hosts, reach(arg.slice(2)));
    else if (startsWithDash(arg)) {
      // another option
    } else if (arg === "context") {
      if (args[at] === "use") hosts.push(null);
      return;
    } else return;
  }
}

function webHost(arg: string): Reach {
  const rest = splitOnce(arg, "://")?.[1] ?? arg;
  const authority = rest.split(/[/?#]/)[0] ?? "";
  const host = remoteHost(authority, true);
  return host !== null && isLocal(host) ? undefined : host;
}

function looksLikeAddress(arg: string): boolean {
  const authority = arg.split(/[/?#]/)[0] ?? "";
  return (
    arg.includes("://") ||
    (!startsWithDash(arg) &&
      authority !== "" &&
      /^[A-Za-z0-9.\-_:[\]@]+$/.test(authority) &&
      (/[.:]/.test(authority) || asciiLower(authority) === "localhost"))
  );
}

/** curl, wget and HTTPie read freely; a request that sends data or uploads to a host that is not local is a hit. */
function webUpload(tool: string, args: ReadonlyArray<string>): Array<string | null> {
  const httpie = tool !== "curl" && tool !== "wget";
  const sends = (method: string) => !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  let writes = false;
  const addresses: Array<string> = [];
  let at = 0;
  const value = () => args[at++] ?? "";
  const longSends = [
    "--data",
    "--form",
    "--upload-file",
    "--json",
    "--post-data",
    "--post-file",
    "--body-data",
    "--body-file",
  ];
  while (at < args.length) {
    const arg = args[at]!;
    at += 1;
    if (arg === "-X" || arg === "--request" || arg === "--method") writes ||= sends(value());
    else if (arg.startsWith("--request=") || arg.startsWith("--method="))
      writes ||= sends(splitOnce(arg, "=")?.[1] ?? "");
    else if (arg.startsWith("-X") && !arg.startsWith("--")) writes ||= sends(arg.slice(2));
    else if (arg === "-d" || arg === "-F" || arg === "-T") {
      writes = true;
      at += 1;
    } else if (longSends.some((long) => arg.startsWith(long))) {
      writes = true;
      if (!arg.includes("=") && !arg.startsWith("--post-") && !arg.startsWith("--body-")) at += 1;
    } else if (shortFlag(arg) && arg.length > 2 && /[dFT]$/.test(arg) && !httpie) {
      writes = true;
      at += 1;
    } else if (shortFlag(arg) && arg.length > 2 && /^[dFT]/.test(arg.slice(1)) && !httpie) {
      writes = true;
    } else if (WEB_VALUE_OPTIONS.includes(arg)) at += 1;
    else if (startsWithDash(arg)) {
      // another option
    } else if (httpie && !arg.includes("://") && /^[A-Z]+$/.test(arg)) writes ||= sends(arg);
    else if (
      httpie &&
      !arg.includes("==") &&
      (() => {
        const name = splitOnce(arg, "=")?.[0];
        return name !== undefined && name !== "" && !/[/?.]/.test(name);
      })()
    ) {
      writes = true;
    } else if (looksLikeAddress(arg)) addresses.push(arg);
  }
  if (!writes) return [];
  if (addresses.length === 0) return [null];
  const found: Array<string | null> = [];
  for (const address of addresses) pushReach(found, webHost(address));
  return found;
}

/** nc, telnet and ftp name their server as the first word that is not an option. */
function rawNetwork(tool: string, args: ReadonlyArray<string>): Array<string | null> {
  if (
    ["nc", "ncat", "netcat"].includes(tool) &&
    args.some((a) => a === "--listen" || (shortFlag(a) && a.includes("l")))
  ) {
    return [];
  }
  const [positional] = options(args, "IiOPpqsTwXxVecbl");
  if (positional[0] === undefined) return [null];
  const found: Array<string | null> = [];
  pushReach(found, webHost(positional[0]));
  return found;
}

/** The servers the arguments name, and whether they name one at all (a local one counts). */
function databaseReach(
  tool: string,
  args: ReadonlyArray<string>,
): readonly [Array<string | null>, boolean] {
  const found: Array<string | null> = [];
  let namedAny = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    let named: string | undefined;
    if (arg === "-h" || arg === "--host") named = args[++i];
    else if (arg.startsWith("--host=")) named = arg.slice("--host=".length);
    else if (arg.startsWith("-h") && !arg.startsWith("--")) named = arg.slice(2);
    if (named !== undefined) {
      namedAny = true;
      pushReach(found, reach(named));
    } else if (arg === "--socket" || arg.startsWith("--socket=")) {
      namedAny = true;
    } else if (arg.includes("://")) {
      namedAny = true;
      pushReach(found, reach(arg));
    } else if (
      ["--login-path", "--defaults-file", "--defaults-extra-file", "--defaults-group-suffix"].some(
        (o) => arg.startsWith(o),
      )
    ) {
      // the server is named in a file this matcher does not read
      found.push(null);
    } else if (POSTGRES_CLIENTS.includes(tool)) {
      // `\c` and `\connect` inside a command or a script switch the server
      if (arg.includes("\\connect") || arg.includes("\\c ") || arg.trimEnd().endsWith("\\c"))
        found.push(null);
      const conninfo = arg.startsWith("-d") ? arg.slice(2) : arg;
      for (const part of words(conninfo)) {
        const setting = part.startsWith("--") ? (splitOnce(part, "=")?.[1] ?? "") : part;
        const split = splitOnce(setting, "=");
        if (split === undefined) continue;
        if (split[0] === "host" || split[0] === "hostaddr") {
          namedAny = true;
          pushReach(found, reach(split[1]));
        } else if (split[0] === "service") found.push(null);
      }
    } else if (
      (tool === "mongosh" || tool === "mongo") &&
      !startsWithDash(arg) &&
      !arg.endsWith(".js") &&
      /[.:/]/.test(arg)
    ) {
      namedAny = true;
      pushReach(found, reach(arg.split(/[:/]/)[0] ?? ""));
    }
  }
  return [found, namedAny];
}

function options(
  args: ReadonlyArray<string>,
  valueFlags: string,
): readonly [Array<string>, Array<readonly [string, string]>] {
  const positional: Array<string> = [];
  const values: Array<readonly [string, string]> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.length < 2 || !arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    if (arg.startsWith("--")) continue;
    const chars = Array.from(arg);
    const at = chars.findIndex((c, index) => index > 0 && valueFlags.includes(c));
    if (at < 0) continue;
    const attached = chars.slice(at + 1).join("");
    if (attached !== "") values.push([chars[at]!, attached]);
    else if (args[i + 1] !== undefined) values.push([chars[at]!, args[++i]!]);
  }
  return [positional, values];
}

function isRemote(arg: string): boolean {
  if (arg.includes("://")) return true;
  const split = splitOnce(arg, ":");
  return split !== undefined && split[0] !== "" && !/[/ \t]/.test(split[0]);
}

function plainHost(host: string): string | null {
  return host !== "" && /^[A-Za-z0-9._-]+$/.test(host) ? asciiLower(host) : null;
}

/** The host of `[user@]host[:rest]` or `scheme://[user@]host[:port][/path]`, or null when it is not a literal name. */
function remoteHost(arg: string, colonAllowed: boolean): string | null {
  let address: string;
  let at: number;
  let colon = colonAllowed;
  const split = splitOnce(arg, "://");
  if (split !== undefined) {
    address = split[1].split("/")[0] ?? "";
    at = address.lastIndexOf("@");
    colon = true;
  } else {
    address = arg;
    const found = arg.indexOf("@");
    at = found >= 0 && !/[:/[]/.test(arg.slice(0, found)) ? found : -1;
  }
  if (at >= 0) address = address.slice(at + 1);
  if (address.startsWith("[")) {
    const bracketed = splitOnce(address.slice(1), "]");
    if (bracketed === undefined) return null;
    const ip = bracketed[0];
    return ip !== "" && /^[0-9A-Fa-f:.]+$/.test(ip) ? asciiLower(ip) : null;
  }
  const hostPart = splitOnce(address, ":");
  if (hostPart === undefined) return plainHost(address);
  return colon ? plainHost(hostPart[0]) : null;
}

const CHANGES_FILES = [
  "rm",
  "rmdir",
  "mv",
  "cp",
  "dd",
  "truncate",
  "shred",
  "tee",
  "ln",
  "touch",
  "mkdir",
  "chmod",
  "chown",
  "chgrp",
  "rsync",
  "scp",
  "sftp",
  "unzip",
  "install",
  "patch",
];
const CHANGES_RIGHTS = [
  "sudo",
  "su",
  "doas",
  "kill",
  "pkill",
  "killall",
  "reboot",
  "shutdown",
  "halt",
  "poweroff",
];
const UNREADABLE = ["eval", "source", "sh", "bash", "zsh", "dash", "mosh", "autossh"];
const RELEASES = ["forge", "envoy", "dep", "vapor"];
const SERVICE_READS = [
  "status",
  "list-units",
  "list-timers",
  "is-active",
  "is-enabled",
  "show",
  "cat",
];
const GIT_CHANGES = [
  "push",
  "pull",
  "reset",
  "checkout",
  "merge",
  "rebase",
  "clean",
  "stash",
  "commit",
  "revert",
  "cherry-pick",
  "apply",
  "am",
  "rm",
  "mv",
  "restore",
  "switch",
  "gc",
  "init",
];
const PACKAGE_MANAGERS = [
  "composer",
  "npm",
  "yarn",
  "pnpm",
  "pip",
  "pip3",
  "apt",
  "apt-get",
  "brew",
  "gem",
  "bun",
];
const PACKAGE_READS = [
  "show",
  "list",
  "ls",
  "outdated",
  "info",
  "why",
  "audit",
  "view",
  "--version",
  "-v",
];
// `tinker` is here because its code is judged by CODE_WRITES
const ARTISAN_READS = [
  "list",
  "about",
  "route:list",
  "schedule:list",
  "migrate:status",
  "--version",
  "-v",
  "env",
  "tinker",
];
// calls in PHP code that write, send or run something; code without any of them is taken to only read
const CODE_WRITES = [
  "->save(",
  "->update(",
  "->delete(",
  "->forcedelete(",
  "->destroy(",
  "::destroy(",
  "::create(",
  "->create(",
  "->insert(",
  "::insert(",
  "->upsert(",
  "::upsert(",
  "->increment(",
  "->decrement(",
  "truncate(",
  "->restore(",
  "->sync(",
  "->attach(",
  "->detach(",
  "->touch(",
  "->push(",
  "->fill(",
  "updateorcreate(",
  "firstorcreate(",
  "db::statement",
  "db::unprepared",
  "db::update",
  "db::delete",
  "db::insert",
  "schema::create",
  "schema::drop",
  "schema::table",
  "schema::rename",
  "artisan::call",
  "dispatch(",
  "::dispatch",
  "->handle(",
  "->notify(",
  "mail::",
  "->send(",
  "queue::",
  "cache::forget",
  "cache::flush",
  "cache::put",
  "storage::put",
  "storage::delete",
  "exec(",
  "shell_exec(",
  "dispatch_now(",
  "dispatch_sync(",
  "system(",
  "passthru(",
  "proc_open(",
  "popen(",
  "eval(",
  "file_put_contents(",
  "unlink(",
  "rename(",
  "copy(",
  "mkdir(",
  "rmdir(",
  "fwrite(",
  "fopen(",
  "curl_",
  "->query(",
  "->execute(",
];
const CONTAINER_READS = [
  "ps",
  "logs",
  "get",
  "describe",
  "images",
  "inspect",
  "version",
  "top",
  "stats",
  "info",
];
const SQL_WRITES = [
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "truncate",
  "create",
  "replace",
  "rename",
  "grant",
  "revoke",
  "load",
  "call",
  "global",
];
const DATABASE_TOOLS_THAT_WRITE = [
  "pg_restore",
  "createdb",
  "dropdb",
  "createuser",
  "dropuser",
  "vacuumdb",
  "reindexdb",
  "clusterdb",
  "mysqlimport",
  "mariadb-import",
  "mongosh",
  "mongo",
  "mongorestore",
  "mongoimport",
  "pgbench",
];
const WEB_SENDS = [
  "-d",
  "--data",
  "--data-binary",
  "--data-raw",
  "--data-urlencode",
  "-f",
  "--form",
  "-t",
  "--upload-file",
  "--json",
  "-o",
  "--output",
  "--remote-name",
  "post",
  "put",
  "delete",
];

const UNREAD = "the app cannot read what it runs";
const FILES = "it can change files";

/**
 * Why a command must go to the owner even on a server they trust: it can change that server, or
 * the app cannot tell what it runs. What is not on a list here is taken to only read.
 */
export function destructive(command: string): string | undefined {
  const lower = command.toLowerCase();
  // PHP given on the line: tinker's input or `php -r`
  const code =
    lower.includes("tinker") ||
    (lower.includes("php") && (lower.includes(" -r ") || lower.includes("<?php")));
  // a name counts only where it starts: `InvoicesQueue::where` is not the `Queue::` facade
  const calls = (call: string) => {
    for (let at = lower.indexOf(call); at >= 0; at = lower.indexOf(call, at + 1)) {
      if (!/^[a-z]/i.test(call) || !identifier(lower[at - 1])) return true;
    }
    return false;
  };
  if (code && CODE_WRITES.some(calls)) return "it runs code that can write";
  const chars = Array.from(command);
  for (let at = 0; at < chars.length; at++) {
    // `=>`, `->` and `>=` in code are not redirections
    const arrow =
      code && ((at > 0 && ["=", "-"].includes(chars[at - 1]!)) || chars[at + 1] === "=");
    if (chars[at] !== ">" || chars[at + 1] === ">" || arrow) continue;
    let skip = at + 1;
    while (chars[skip] === " ") skip += 1;
    const target = chars.slice(skip, skip + 9).join("");
    if (!(target.startsWith("/dev/null") || target.startsWith("&1") || target.startsWith("&2")))
      return FILES;
  }
  // separators stay as their own word, so the end of a command is seen
  const spaced = chars
    .map((c) =>
      [";", "|", "&", "(", ")", "\n", "`"].includes(c)
        ? " ; "
        : ["'", '"'].includes(c)
          ? " "
          : asciiLower(c),
    )
    .join("");
  const list = words(spaced).map(lastSegment);
  const database = list.some(isDbClient);
  // a here-document is on the line and is read with it; a file is not
  if (database && command.replaceAll("<<", "").includes("<")) return "it runs SQL from a file";
  for (let at = 0; at < list.length; at++) {
    const reason = reasonFor(list[at]!, list.slice(at + 1), database);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

function reasonFor(
  word: string,
  rest: ReadonlyArray<string>,
  database: boolean,
): string | undefined {
  const next = rest.find((w) => !startsWithDash(w)) ?? ";";
  const first = rest[0] ?? "";
  const untilEnd = rest.includes(";") ? rest.slice(0, rest.indexOf(";")) : rest;
  if (CHANGES_FILES.includes(word)) return FILES;
  if ((word === "sed" || word === "perl") && untilEnd.some((w) => w.startsWith("-i"))) return FILES;
  if (word === "tar" && /[xc]/.test(first)) return FILES;
  if (CHANGES_RIGHTS.includes(word)) return "it runs as another user or stops a process";
  if (UNREADABLE.includes(word) || ["nc", "ncat", "netcat", "telnet", "ftp", "lftp"].includes(word))
    return UNREAD;
  if (["python", "python3", "node", "ruby", "perl"].includes(word) && ["-c", "-e"].includes(first))
    return UNREAD;
  if (RELEASES.includes(word)) return "it releases or changes the app";
  if ((word === "systemctl" || word === "supervisorctl") && !SERVICE_READS.includes(next))
    return "it changes a service";
  if (word === "service" && !rest.slice(0, 2).includes("status")) return "it changes a service";
  if (word === "crontab" && rest[0] !== "-l") return "it changes the scheduled jobs";
  if (word === "git" && GIT_CHANGES.includes(gitSubcommand(rest)))
    return "it changes the repository";
  if (PACKAGE_MANAGERS.includes(word) && !PACKAGE_READS.includes(first))
    return "it changes what is installed";
  if (word === "artisan" && !ARTISAN_READS.includes(first))
    return "it runs an artisan command that can change the app";
  if (
    ["docker", "kubectl", "helm", "docker-compose"].includes(word) &&
    !CONTAINER_READS.includes(next)
  )
    return "it changes containers";
  // `-o /dev/null` throws the answer away; the path is cut to its last part above
  if (
    ["curl", "http", "https", "xh"].includes(word) &&
    untilEnd.some(
      (w, at) =>
        WEB_SENDS.includes(w) && !(["-o", "--output"].includes(w) && rest[at + 1] === "null"),
    )
  )
    return "it sends data or writes a file";
  if (word === "wget" && !untilEnd.some((w) => w.endsWith("o-"))) return FILES;
  if (DATABASE_TOOLS_THAT_WRITE.includes(word)) return "it can write to the database";
  if (
    (word === "mysqladmin" || word === "mariadb-admin") &&
    !["status", "ping", "processlist", "version", "variables", "extended-status"].includes(next)
  )
    return "it can change the database server";
  if (
    (word === "redis-cli" || word === "valkey-cli") &&
    !["get", "keys", "info", "ping", "ttl", "llen", "scan", "type", "exists", "dbsize"].includes(
      next,
    )
  )
    return "it can write to the database";
  if (database && SQL_WRITES.includes(word)) return "it writes to the database";
  if (word === "ssh" && interactive(rest)) return "it opens an interactive connection";
  return undefined;
}

/** The first word after `git` that is not an option or an option's value. */
function gitSubcommand(rest: ReadonlyArray<string>): string {
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (["-c", "-C", "--git-dir", "--work-tree"].includes(word)) i += 1;
    else if (!startsWithDash(word)) return word;
  }
  return "";
}

/** `ssh` with a destination and nothing to run there. */
function interactive(rest: ReadonlyArray<string>): boolean {
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (["-p", "-l", "-i", "-o"].includes(word)) i += 1;
    else if (startsWithDash(word)) {
      // a flag
    } else if (word === ";") return true;
    else return rest[i + 1] === undefined || rest[i + 1] === ";";
  }
  return true;
}

const plainWords = (command: string) => words(command.replace(/[;|&()\n'"]/g, " "));

/** The command reaches nothing but the checkout's own git remote, and only to read from it. */
export function readsGitOnly(command: string, hits: ReadonlyArray<GateHit>): boolean {
  const list = plainWords(command);
  const remote = list
    .flatMap((word, at) => (lastSegment(word) === "git" ? [gitSubcommand(list.slice(at + 1))] : []))
    .filter((sub) => GIT_REMOTE_COMMANDS.includes(sub));
  return (
    hits.length > 0 &&
    hits.every((hit) => hit.tool === "git" && hit.host !== null) &&
    remote.length > 0 &&
    remote.every((sub) => ["fetch", "pull", "ls-remote"].includes(sub))
  );
}

/** The command adds a git worktree: a second working folder, which the app does not allow. */
export function makesWorktree(command: string): boolean {
  const list = plainWords(command);
  return list.some((word, at) => {
    const rest = list.slice(at + 1);
    if (lastSegment(word) !== "git" || gitSubcommand(rest) !== "worktree") return false;
    return rest[rest.indexOf("worktree") + 1] === "add";
  });
}
