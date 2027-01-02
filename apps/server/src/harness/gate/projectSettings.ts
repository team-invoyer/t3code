// oxlint-disable effecttsgo/node-builtin-import -- a 1:1 port of Harness's synchronous settings scan; it runs once per session start.
// Port of Harness `project_settings.rs`: folder Claude settings run with the owner's rights and an
// agent can write them, so no session starts where the owner has not seen them. The CLI loads
// `.claude/settings(.local).json` of the folder only, and skills/commands/agents of it and its parents.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const DEPTH = 4;
const FILE_BYTES = 1 << 20;
/** As much of the files that are not shown is read for their hashes, in one look at a folder. */
const HASHED_BYTES = 5 << 20;

// Keys whose presence can change what runs. `permissions` counts only with `allow` rules or a default mode.
const RUNNING_KEYS = [
  "hooks",
  "disableAllHooks",
  "env",
  "statusLine",
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "otelHeadersHelper",
  "enabledPlugins",
  "extraKnownMarketplaces",
  "enableAllProjectMcpServers",
];

export interface SettingsSource {
  readonly path: string;
  readonly text: string;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** The parts of one settings file that can change what runs; a file that is not JSON counts whole. */
function settingsPart(text: string): string | undefined {
  if (text.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return text;
  const map = parsed as Record<string, unknown>;
  const part: Record<string, unknown> = {};
  for (const key of RUNNING_KEYS) if (key in map) part[key] = canonical(map[key]);
  const permissions = map.permissions;
  if (permissions !== null && typeof permissions === "object" && !Array.isArray(permissions)) {
    const kept: Record<string, unknown> = {};
    for (const key of ["allow", "defaultMode"]) {
      const value = (permissions as Record<string, unknown>)[key];
      if (value !== undefined && !(Array.isArray(value) && value.length === 0))
        kept[key] = canonical(value);
    }
    if (Object.keys(kept).length > 0) part.permissions = kept;
  } else if (permissions !== undefined) {
    part.permissions = canonical(permissions);
  }
  return Object.keys(part).length === 0 ? undefined : JSON.stringify(canonical(part), null, 2);
}

/** The frontmatter of a skill, command or agent file, when it has a `hooks` key of its own. */
function frontmatterHooks(text: string): string | undefined {
  if (!text.startsWith("---")) return undefined;
  const rest = text.slice(3);
  const end = rest.indexOf("\n---");
  if (end < 0) return undefined;
  const block = rest.slice(0, end);
  const has = block.split("\n").some((line) => /^hooks['"]*\s*:/.test(line.replace(/^['"]+/, "")));
  return has ? block.trim() : undefined;
}

const MAY_SET = "It may set disableAllHooks or anything else.";
/** What counts as the text of a file whose content is unknown: no settings are not the same. */
const UNREAD = `This is no plain file, it can't be read, or it is larger than 5 MB. ${MAY_SET} The folder can't be approved while it is there.`;
export const isUnread = ({ text }: SettingsSource) => text === UNREAD;

/** The text that stands for a file too large to show: another one for every other content. */
function hashed(path: string, left: { bytes: number }): string {
  let file: number | undefined;
  try {
    // A pipe that took the file's place in the meantime must not stop the app.
    file = NodeFS.openSync(path, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK);
    const found = NodeFS.fstatSync(file);
    if (!found.isFile() || found.size > left.bytes) return UNREAD;
    const hash = NodeCrypto.createHash("sha256");
    const piece = Buffer.allocUnsafe(FILE_BYTES);
    for (let size = NodeFS.readSync(file, piece); size > 0; size = NodeFS.readSync(file, piece)) {
      left.bytes -= size;
      if (left.bytes < 0) return UNREAD;
      hash.update(piece.subarray(0, size));
    }
    return `This file is larger than 1 MB, so it is not shown. ${MAY_SET} SHA-256 of its content: ${hash.digest("hex")}`;
  } catch {
    return UNREAD;
  } finally {
    if (file !== undefined) NodeFS.closeSync(file);
  }
}

/** `undefined` when there is no such file, `null` when it can't be read or is no plain one: a pipe would stop the app. */
export function readPlain(path: string): string | null | undefined {
  try {
    const found = NodeFS.statSync(path, { throwIfNoEntry: false });
    if (found === undefined || found.isDirectory()) return undefined;
    return found.isFile() && found.size <= FILE_BYTES ? NodeFS.readFileSync(path, "utf8") : null;
  } catch (error) {
    // something on the way there is no folder
    return (error as NodeJS.ErrnoException).code === "ENOTDIR" ? undefined : null;
  }
}

const real = (path: string) => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return undefined;
  }
};

function markdownFiles(root: string, depth: number, into: Array<string>): void {
  let entries: Array<NodeFS.Dirent>;
  try {
    entries = NodeFS.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = NodePath.join(root, entry.name);
    const directory =
      entry.isDirectory() ||
      (entry.isSymbolicLink() && NodeFS.statSync(path, { throwIfNoEntry: false })?.isDirectory());
    if (directory) {
      if (depth > 0) markdownFiles(path, depth - 1, into);
    } else if (path.endsWith(".md")) {
      into.push(path);
    }
  }
}

/** The folder and its parents up to, not including, the owner's home; the path as given and as it resolves. */
function folders(cwd: string, home: string): Array<string> {
  const homeReal = real(home);
  const seen = new Set<string>();
  const found: Array<string> = [];
  for (const start of [cwd, real(cwd)]) {
    if (start === undefined) continue;
    for (let folder = start; ; folder = NodePath.dirname(folder)) {
      if (folder === home || folder === homeReal) break;
      if (!seen.has(folder)) {
        seen.add(folder);
        found.push(folder);
      }
      if (NodePath.dirname(folder) === folder) break;
    }
  }
  return found;
}

/** The text of the owner's own Claude settings, which every session loads. */
export const userSettings = (home: string): string | undefined => {
  const text = readPlain(NodePath.join(home, ".claude", "settings.json"));
  return text === null ? UNREAD : text;
};

/** Everything in and above `cwd` the CLI would load that can change what runs, in a fixed order. */
export function scan(cwd: string, home: string = NodeOS.homedir()): Array<SettingsSource> {
  const sources: Array<SettingsSource> = [];
  const left = { bytes: HASHED_BYTES };
  const names = ["settings.json", "settings.local.json"];
  const settings = names.map((name) => NodePath.join(cwd, ".claude", name));
  const resolved = real(cwd);
  if (resolved !== undefined)
    settings.push(...names.map((name) => NodePath.join(resolved, ".claude", name)));
  const seen = new Set<string>();
  for (const path of settings) {
    const key = real(path) ?? path;
    if (seen.has(key)) continue;
    const text = readPlain(path);
    const part =
      text === undefined ? undefined : text === null ? hashed(path, left) : settingsPart(text);
    if (part !== undefined) {
      seen.add(key);
      sources.push({ path, text: part });
    }
  }
  const files: Array<string> = [];
  for (const folder of folders(cwd, home)) {
    for (const kind of ["skills", "commands", "agents"])
      markdownFiles(NodePath.join(folder, ".claude", kind), DEPTH, files);
  }
  for (const path of [...new Set(files)].toSorted()) {
    const key = real(path) ?? path;
    if (seen.has(key)) continue;
    const text = readPlain(path);
    const hooks =
      text === undefined ? undefined : text === null ? hashed(path, left) : frontmatterHooks(text);
    if (hooks !== undefined) {
      seen.add(key);
      sources.push({ path, text: hooks });
    }
  }
  return sources;
}

/** A digest of the folder and what the owner is shown about it: an approval holds only for exactly this. */
export function settingsDigest(cwd: string, sources: ReadonlyArray<SettingsSource>): string {
  const hash = NodeCrypto.createHash("sha256").update(`${cwd.length}:${cwd};`);
  for (const source of sources) {
    hash.update(`${source.path.length}:${source.path}${source.text.length}:${source.text};`);
  }
  return hash.digest("hex");
}
