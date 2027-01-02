import { braces } from "./shellText.ts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a tool call's input; no IO.
import * as NodePath from "node:path";

import { SHARED_FOLDERS } from "../accounts/linkedHome.ts";
import { landing } from "./outside.ts";

// What only the server and the owner's Chrome may touch: the Keychain items Harness keeps
// (accounts' tokens, the gate's ledgers) and Claude Code's own, the native host's secret and
// socket, which hand out plaintext fills, the keys that sign phone alerts and sessions, and the files that say
// who an extra login is signed in as. An agent's tools are refused them outright, never asked about.

export const OWNER_SECRET =
  "That is one of the owner's secrets (a Resolver Keychain item, the 1Password native host, a key of the server's or an account's sign-in), which agents may not touch.";

/** What the server signs its sessions with, the owner's too. */
const SERVER_KEYS = ".harness/userdata/secrets";
// A folder that holds them counts too: a recursive search reads what is inside.
const SECRET_NAMES = [
  "host.secret",
  "credentials.sock",
  "native-host",
  "application support/harness",
  ".harness/keys",
  SERVER_KEYS,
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
  const lower = plainSlashes(text.toLowerCase());
  return SECRET_NAMES.some((name) => lower.includes(name)) || LOGIN_FILES.test(lower);
};

/**
 * Why a shell command is refused, or undefined. Quotes, escapes and a glob from the home folder do
 * not hide a name; one built at runtime still passes: best effort.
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

/** The key that signs phone alerts lies there, under a name Apple gave it. */
const pushKeyFolder = (home: string) => NodePath.join(home, ".harness", "keys");

/** The folders that hold the native host's secret and socket, and the push key. */
const secretFolders = (home: string) => [
  NodePath.join(home, "Library", "Application Support", "Harness", "native-host"),
  NodePath.join(home, ".harness", "run"),
  pushKeyFolder(home),
  NodePath.join(home, SERVER_KEYS),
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
    pushKeyFolder(home),
    NodePath.dirname(NodePath.join(home, SERVER_KEYS)),
    NodePath.join(home, SERVER_KEYS),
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

/** What a word may name: `~`, `$HOME` and `{a,b}` written out, behind `=` and `:` too. */
const wordPaths = (word: string, home: string): ReadonlyArray<string> =>
  (/[=:]/u.test(word) ? [word, ...word.split(/[=:]/u)] : [word])
    .flatMap((part) =>
      braces(
        part.replace(/^~(?=\/|$)/u, home).replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/gu, home),
      ),
    )
    .map(plainSlashes);

const commandPaths = (command: string, home: string): ReadonlyArray<string> =>
  shellWords(command).flatMap((word) => wordPaths(word, home));

/** A `cd` with nothing behind it goes home. */
const BARE_CD = /(?<![\w./-])cd(?=[ \t]*(?:$|[;&|)\n]))/gu;

/** macOS takes no longer path, so a folder beyond it is none. */
const PATH_MAX = 1024;

/** What a command names, each relative path from the folder the command went into before it. */
function* reachedPaths(command: string, home: string, cwd: string | undefined) {
  let folder: string | null = cwd ?? null;
  let entering = false;
  for (const word of shellWords(command.replace(BARE_CD, "cd ~"))) {
    const paths = wordPaths(word, home);
    for (const path of paths) {
      if (path.includes("/")) yield path;
      if (folder !== null && !path.startsWith("/")) yield `${folder}/${path}`;
    }
    if (word === "cd" || word === "pushd") entering = true;
    else if (entering && !word.startsWith("-")) {
      const [path = ""] = paths;
      if (path.startsWith("/")) folder = NodePath.normalize(path);
      else if (folder !== null) folder = NodePath.join(folder, path);
      if (folder !== null && folder.length > PATH_MAX) folder = null;
      entering = false;
    }
  }
}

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

// Apple calls the file AuthKey_<id>.p8, and the owner may have it in another folder as well.
const KEY_FILE = /\.p8(?![a-z0-9_])|authkey_/iu;
const A_KEY_FILE = "authkey_x.p8";
/** What a glob for any file matches too, so it says nothing about keys. */
const ANOTHER_FILE = "authkey_x.py";
/** What a search for keys looks for, in names or in what the files say. */
const KEY_WORDS = /(?<![a-z0-9])p8(?![a-z0-9])|private.{0,3}key/iu;
/** Programs that always search the whole disk. */
const DISK_SEARCH = /(?:^|\/)(?:mdfind|g?locate)$/u;

/** Whether a command names a push key's file, or looks for one in the whole home folder. */
const looksForKey = (command: string, home: string): boolean => {
  const paths = commandPaths(command, home);
  const namesFile = (path: string) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    return KEY_FILE.test(path) || (globNames(name, A_KEY_FILE) && !globNames(name, ANOTHER_FILE));
  };
  if (paths.some(namesFile)) return true;
  if (!KEY_WORDS.test(command.replace(/["'\\]/gu, ""))) return false;
  const parts = home.toLowerCase().split("/");
  const homeAndAbove = parts.map((_, at) => parts.slice(0, at + 1).join("/") || "/");
  return paths.some((path) => {
    const folder = path.replace(/(?<=.)\/$/u, "");
    return DISK_SEARCH.test(path) || homeAndAbove.some((above) => globNames(folder, above));
  });
};

/**
 * Why an unsandboxed shell command is refused, or undefined. Outside the sandbox the read-deny
 * list does not hold, so a glob or a `~`/`$HOME` path that reaches the native host's folders or the
 * push key's, or a Harness folder above them, is refused too, and so is looking for the key's file.
 * Best effort: a recursive read of the home folder that names no key still passes.
 */
export function unsandboxedSecretRefusal(
  command: string,
  home: string,
  /** Where the shell stands, when that is known. */
  cwd?: string,
): string | undefined {
  const refused = secretCommandRefusal(command, home);
  if (refused !== undefined) return refused;
  if (looksForKey(command, home)) return OWNER_SECRET;
  const targets = unsandboxedTargets(home);
  const keyFolders = [pushKeyFolder(home), NodePath.join(home, SERVER_KEYS)];
  const reached = new Set(reachedPaths(command, home, cwd));
  for (const named of [...reached, ...[...reached].flatMap(globLandings)]) {
    const path = NodePath.normalize(named);
    // `**/` ends in the slash that makes it reach into folders
    const glob = path.length > 1 ? path.replace(/(?<!\*\*)\/$/u, "") : path;
    if (targets.some((target) => globNames(glob, target))) return OWNER_SECRET;
    // A key's file can have any name, so whatever is named in its folder counts.
    const folder = glob.slice(0, glob.lastIndexOf("/"));
    if (keyFolders.some((keys) => globNames(folder, keys.toLowerCase()))) return OWNER_SECRET;
    if (namesSecret(path)) return OWNER_SECRET;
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
  return wild === -1 ? pattern : pattern.slice(0, pattern.lastIndexOf("/", wild) + 1) || ".";
};

/** macOS shows the whole disk below this folder a second time. */
const SAME_DISK = /^\/System\/Volumes\/Data(?=\/)/iu;
/** Where an absolute path really leads: the system goes up from where a link led, a program may not. */
const landings = (path: string): ReadonlyArray<string> =>
  [...new Set([path, NodePath.normalize(path)])].map((way) =>
    landing(way.replace(SAME_DISK, "")).replace(SAME_DISK, ""),
  );
const globLandings = (glob: string): ReadonlyArray<string> => {
  const base = globBase(glob);
  return glob.startsWith("/")
    ? landings(base).map((folder) => NodePath.join(folder, glob.slice(base.length)))
    : [];
};

/** A search there reads the secret's folder: the path is that folder or one above it. */
const holdsSecret = (raw: string, home: string) => {
  const path = absolute(raw, home)?.toLowerCase();
  return (
    path !== undefined &&
    (LOGIN_HOLDER.test(path) ||
      secretFolders(home)
        .flatMap((folder) => [folder, landing(folder)])
        .some((folder) => {
          const relative = NodePath.relative(path, folder.toLowerCase());
          return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
        }))
  );
};

const SEARCH_TOOLS = ["Grep", "Glob"];

/**
 * The path a file tool's call names among the owner's secrets, or a folder above them a search
 * would read, or undefined. Links are followed. Of a relative path only the names are checked while
 * nobody knows where the session stands.
 */
export function secretFilePath(
  toolName: string,
  toolInput: unknown,
  home: string,
  cwd?: string,
): string | undefined {
  if (toolInput === null || typeof toolInput !== "object") return undefined;
  const fields = toolInput as Record<string, unknown>;
  const from = (folder: string | undefined, raw: string) => {
    const path = raw === "~" || raw.startsWith("~/") ? `${home}${raw.slice(1)}` : raw;
    return path.startsWith("/") || folder === undefined ? path : `${folder}/${path}`;
  };
  const isSecret = (path: string) =>
    [path, NodePath.normalize(path), ...(path.startsWith("/") ? landings(path) : [])].some(
      (way) => namesSecret(way) || holdsSecret(way, home),
    );
  const named = FILE_FIELDS.flatMap((field) => {
    const value = fields[field];
    return typeof value === "string" ? [value] : [];
  });
  const { path, pattern } = fields;
  const searched = typeof path === "string" ? from(cwd, path) : cwd;
  // Glob's pattern is a path; Grep's is a regex and never counts.
  const base = toolName === "Glob" && typeof pattern === "string" ? globBase(pattern) : ".";
  return (
    named.find((value) => isSecret(from(cwd, value))) ??
    (SEARCH_TOOLS.includes(toolName) ? [from(searched, base)].find(isSecret) : undefined)
  );
}
