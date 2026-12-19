// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a tool call's input; no IO.
import * as NodePath from "node:path";

// What only the server and the owner's Chrome may touch: the Keychain items Harness keeps
// (accounts' tokens, the gate's ledgers) and the native host's secret and socket, which hand
// out plaintext fills. An agent's tools are refused them outright, never asked about.

export const OWNER_SECRET =
  "That is one of the owner's secrets (a Harness Keychain item or the 1Password native host), which agents may not touch.";

// A folder that holds them counts too: a recursive search reads what is inside.
const SECRET_NAMES = [
  "host.secret",
  "credentials.sock",
  "native-host",
  "application support/harness",
];
// Harness Keychain services: `harness-account-*`, `gate-trusted-hosts`, `gate-project-settings`.
const KEYCHAIN_SERVICE = /(harness|gate)-/i;
const KEYCHAIN_DUMPS = ["dump-keychain", "export"];
const FILE_FIELDS = ["file_path", "notebook_path", "path"];

const namesSecret = (text: string) => {
  const lower = text.toLowerCase();
  return SECRET_NAMES.some((name) => lower.includes(name));
};

/** Why a shell command is refused, or undefined. Quotes and escapes do not hide a name. */
export function secretCommandRefusal(command: string): string | undefined {
  const plain = command.replace(/["'\\]/g, "");
  if (namesSecret(plain)) return OWNER_SECRET;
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
    secretFolders(home).some((folder) => {
      const relative = NodePath.relative(path, folder);
      return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
    })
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
    if (typeof value === "string" && (namesSecret(value) || holdsSecret(value, home))) return value;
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
