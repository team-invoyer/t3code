// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a tool call's input; no IO.
import * as NodePath from "node:path";

import { SHARED_FOLDERS } from "../accounts/linkedHome.ts";
import { braces } from "./outside.ts";

// What only the server and the owner's Chrome may touch: the Keychain items Harness keeps
// (accounts' tokens, the gate's ledgers) and Claude Code's own, the native host's secret and
// socket, which hand out plaintext fills, and the files that say who an extra login is signed in
// as. An agent's tools are refused them outright, never asked about.

export const OWNER_SECRET =
  "That is one of the owner's secrets (a Resolver Keychain item, the 1Password native host or an account's sign-in), which agents may not touch.";

// A folder that holds them counts too: a recursive search reads what is inside.
const SECRET_NAMES = [
  "host.secret",
  "credentials.sock",
  "native-host",
  "application support/harness",
];
// Harness Keychain services: `harness-account-*`, `gate-trusted-hosts`, `gate-project-settings`.
// Claude Code keeps Main's token as `Claude Code-credentials`, a login's with a hash behind it.
const KEYCHAIN_SERVICE = /(harness|gate)-|code-credentials/i;
const KEYCHAIN_DUMPS = ["dump-keychain", "export"];
const FILE_FIELDS = ["file_path", "notebook_path", "path"];

/** A login's own files in ~/.claude-logins/<login>/.claude; the rest there is shared. */
const LOGIN_FILES =
  /\.claude-logins\/[^/\s]+\/\.claude\/(\.credentials\.json|\.claude\.json|backups)/;
/** The folders that hold those files, for a search. */
const LOGIN_HOLDER = /\.claude-logins(\/[^/]+(\/\.claude)?)?\/?$/;
const LOGINS = ".claude-logins";
/** Below a folder a login shares; the CLI hands its chats such paths. Never the link itself. */
const LOGIN_SHARED = new RegExp(
  `\\.claude-logins/[^/]+/\\.claude/(${SHARED_FOLDERS.join("|")})/(?=[^/\\s])`,
  "g",
);

/** Doubled slashes, `/./` and a last `/.` name the same path. */
const plainSlashes = (text: string) => text.replace(/\/(\.?\/)+/gu, "/").replace(/\/\.$/u, "/");

const namesSecret = (text: string) => {
  const lower = text.toLowerCase();
  return SECRET_NAMES.some((name) => lower.includes(name)) || LOGIN_FILES.test(plainSlashes(lower));
};

/**
 * Why a shell command is refused, or undefined. Quotes, escapes and a glob from the home folder do
 * not hide a name; one built at runtime, or a `cd` there in steps, still passes: best effort.
 */
export function secretCommandRefusal(command: string, home: string): string | undefined {
  const plain = command.replace(/["'\\]/g, "");
  if (namesSecret(plain)) return OWNER_SECRET;
  if (commandPaths(command, home).some((path) => reachesLogin(path, home))) return OWNER_SECRET;
  for (const part of plain.split(/[;&|()\n`]|\$\(/)) {
    const words = part.split(/\s+/u).filter((word) => word.length > 0);
    const at = words.findIndex((word) => word.slice(word.lastIndexOf("/") + 1) === "security");
    if (at === -1) continue;
    const rest = words.slice(at + 1);
    if (rest.some((word) => KEYCHAIN_DUMPS.includes(word) || KEYCHAIN_SERVICE.test(word)))
      return OWNER_SECRET;
  }
  return undefined;
}

/** The folders that hold the native host's secret and socket. */
const secretFolders = (home: string) => [
  NodePath.join(home, "Library", "Application Support", "Harness", "native-host"),
  NodePath.join(home, ".harness", "run"),
];

/** The secret folders, their files and the Harness folders above them that a recursive read reaches. */
const unsandboxedTargets = (home: string) => {
  const support = NodePath.join(home, "Library", "Application Support", "Harness");
  const run = NodePath.join(home, ".harness", "run");
  return [
    support,
    NodePath.join(support, "native-host"),
    NodePath.join(support, "native-host", "host.secret"),
    NodePath.join(home, ".harness"),
    run,
    NodePath.join(run, "credentials.sock"),
  ].map((target) => target.toLowerCase());
};

/** Shell words as the shell would see them: quotes group, a backslash escapes. */
const shellWords = (command: string) => {
  const words: Array<string> = [];
  let word = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += char;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "\\" && i + 1 < command.length) word += command[++i];
    else if (/[\s;&|()<>`]/u.test(char)) {
      if (word.length > 0) words.push(word);
      word = "";
    } else word += char;
  }
  if (word.length > 0) words.push(word);
  return words;
};

// The parts of a glob: `**/`, stars, `?`, a `[class]`, or a character of its own.
const GLOB_PART = /\*{2,}\/|\*+|\?|\[[!^]?\]?[^\]]*\]|[\s\S]/gu;

/**
 * Whether a glob can name `path`, which is in lower case. It is walked, not made into a regular
 * expression: any text is a glob, and one with many stars must not take minutes. A `[class]` counts
 * as any one character.
 */
const globNames = (glob: string, path: string): boolean => {
  let reached = new Set([0]);
  for (const [part] of glob.replace(/\[([:.=])\w*\1\]/gu, "a").matchAll(GLOB_PART)) {
    const next = new Set<number>();
    for (const at of reached) {
      if (part.startsWith("*")) {
        const folders = part.endsWith("/");
        for (let end = at; end <= path.length; end++) {
          next.add(end);
          if (!folders && path[end] === "/") break;
        }
      } else if (
        part === "?" || part.length > 1
          ? at < path.length && path[at] !== "/"
          : path[at] === part.toLowerCase()
      )
        next.add(at + 1);
    }
    if (next.size === 0) return false;
    reached = next;
  }
  return reached.has(path.length);
};

/** What a command's words may name: `~`, `$HOME` and `{a,b}` written out, behind `=` and `:` too. */
const commandPaths = (command: string, home: string): ReadonlyArray<string> =>
  shellWords(command)
    .flatMap((word) => (/[=:]/u.test(word) ? [word, ...word.split(/[=:]/u)] : [word]))
    .flatMap((word) =>
      braces(
        word.replace(/^~(?=\/|$)/u, home).replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/gu, home),
      ),
    )
    .map(plainSlashes);

/** Whether a path reaches a login's folder outside what it shares: whoever does is that account. */
const reachesLogin = (path: string, home: string): boolean => {
  const lower = path.toLowerCase();
  if (lower.includes(LOGINS)) {
    return lower.includes("/..") || lower.replace(LOGIN_SHARED, "").includes(LOGINS);
  }
  const logins = `${home}/${LOGINS}`.toLowerCase();
  const parts = lower.split("/");
  // The shell matches a leading dot only when it is written, so `~/*` does not count.
  return parts.some(
    (part, at) => /^\..*[*?[]/u.test(part) && globNames(parts.slice(0, at + 1).join("/"), logins),
  );
};

/**
 * Why an unsandboxed shell command is refused, or undefined. Outside the sandbox the read-deny
 * list does not hold, so a glob or a `~`/`$HOME` path that reaches the native host's folders, or
 * a Harness folder above them, is refused too.
 */
export function unsandboxedSecretRefusal(command: string, home: string): string | undefined {
  const refused = secretCommandRefusal(command, home);
  if (refused !== undefined) return refused;
  const targets = unsandboxedTargets(home);
  for (const path of commandPaths(command, home)) {
    if (!path.includes("/")) continue;
    // `**/` ends in the slash that makes it reach into folders
    const glob = path.length > 1 ? path.replace(/(?<!\*\*)\/$/u, "") : path;
    if (targets.some((target) => globNames(glob, target))) return OWNER_SECRET;
  }
  return undefined;
}

/** An absolute (or `~`) path, normalized; null for a relative one, whose base is not known here. */
const absolute = (raw: string, home: string): string | null => {
  const expanded = raw === "~" || raw.startsWith("~/") ? NodePath.join(home, raw.slice(1)) : raw;
  return NodePath.isAbsolute(expanded) ? NodePath.normalize(expanded) : null;
};

/** The folder a glob pattern starts in: everything before its first wildcard. */
const globBase = (pattern: string) => {
  const wild = pattern.search(/[*?[{]/u);
  return wild === -1 ? pattern : pattern.slice(0, pattern.lastIndexOf("/", wild) + 1) || "/";
};

/** A search there reads the secret's folder: the path is that folder or one above it. */
const holdsSecret = (raw: string, home: string) => {
  const path = absolute(raw, home);
  return (
    path !== null &&
    (LOGIN_HOLDER.test(path.toLowerCase()) ||
      secretFolders(home).some((folder) => {
        const relative = NodePath.relative(path, folder);
        return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
      }))
  );
};

/**
 * The path a file tool's call names among the owner's secrets, or a folder above them a search
 * would read, or undefined. A relative path is read against an unknown folder: only its names
 * are checked.
 */
export function secretFilePath(
  toolInput: unknown,
  home: string,
  /** Glob's `pattern` is a path; Grep's is a regex and never counts. */
  globPattern = false,
): string | undefined {
  if (toolInput === null || typeof toolInput !== "object") return undefined;
  const fields = toolInput as Record<string, unknown>;
  for (const field of FILE_FIELDS) {
    const value = fields[field];
    if (typeof value !== "string") continue;
    if (namesSecret(value) || namesSecret(NodePath.normalize(value)) || holdsSecret(value, home))
      return value;
  }
  const pattern = fields.pattern;
  if (
    globPattern &&
    typeof pattern === "string" &&
    fields.path === undefined &&
    holdsSecret(globBase(pattern), home)
  )
    return pattern;
  return undefined;
}
