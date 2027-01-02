// oxlint-disable effecttsgo/node-builtin-import -- a synchronous look at files a command would delete or replace; it only reads names, sizes and times.
// What a change on this Mac would lose for good: a file from before the chat that git can't bring
// back. Read from git's own index, so no git runs in a folder that could tell it what to run.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { indexAt } from "./gitPush.ts";
import { fits, MAX_VALUE, within, type WorkRoots } from "./shellText.ts";

/** More links than any system follows. */
const MAX_LINKS = 40;

/** Where the system writes for `path`: every link on the way is followed, also one to what is not there yet. */
export function landing(path: string): string {
  if (path.length > MAX_VALUE) return path;
  let at = "/";
  let follows = 0;
  const parts = path.split("/").toReversed();
  for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      at = NodePath.dirname(at);
      continue;
    }
    const next = NodePath.join(at, part);
    let link: string | undefined;
    try {
      link = NodeFS.readlinkSync(next);
    } catch (error) {
      // below what is not there is no link either
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !parts.includes(".."))
        return NodePath.join(next, ...parts.toReversed());
    }
    if (link === undefined || ++follows > MAX_LINKS) {
      at = next;
      continue;
    }
    if (link.startsWith("/")) at = "/";
    parts.push(...link.split("/").toReversed());
  }
  return at;
}

/** Where the system finds what a delete of `path` takes. The last link goes itself, unless a `/` behind it follows it. */
export const taken = (path: string, follows = false) =>
  follows ? landing(path) : NodePath.join(landing(NodePath.dirname(path)), NodePath.basename(path));

/** Folders and files that the project's own tools make again. */
const MADE_AGAIN =
  /(?:^|\/)(?:node_modules|vendor|dist|build|target|coverage|tmp|\.next|\.nuxt|\.turbo|\.vite|\.cache|\.expo|\.gradle|\.parcel-cache|\.pytest_cache|\.phpunit\.cache|__pycache__|DerivedData|Pods|playwright-report|test-results)(?:\/|$)|\.(?:log|pyc|tsbuildinfo)$|(?:^|\/)(?:\.DS_Store|\.phpunit\.result\.cache|\.eslintcache)$|\/\.git\/(?:(?!\/\.git\/)[\w/.-])*\.lock$/;
/** How many files of one command are looked at; with more it is not known. */
const MAX_FILES = 20_000;
const MAX_INDEX = 64_000_000;

interface Entry {
  readonly seconds: number;
  readonly size: number;
}

/** What git's index says of each file, by its path in the repository. */
function entries(file: string): ReadonlyMap<string, Entry> | undefined {
  const found = new Map<string, Entry>();
  try {
    if (NodeFS.statSync(file).size > MAX_INDEX) return undefined;
    const data = NodeFS.readFileSync(file);
    const version = data.readUInt32BE(4);
    if (data.toString("latin1", 0, 4) !== "DIRC" || version < 2 || version > 4) return undefined;
    const count = data.readUInt32BE(8);
    let at = 12;
    let last = "";
    for (let index = 0; index < count; index++) {
      const start = at;
      const flags = data.readUInt16BE(at + 60);
      at += 62 + ((flags & 0x4000) === 0 ? 0 : 2);
      let kept = "";
      if (version === 4) {
        // the name says how much of the one before it goes
        let byte = data[at++]!;
        let drops = byte & 0x7f;
        while ((byte & 0x80) !== 0) {
          byte = data[at++]!;
          drops = ((drops + 1) << 7) | (byte & 0x7f);
        }
        kept = last.slice(0, last.length - drops);
      }
      const end = data.indexOf(0, at);
      const name = kept + data.toString("latin1", at, end);
      last = name;
      at = version === 4 ? end + 1 : start + ((end - start + 8) & ~7);
      // `git add -N` keeps no content, and a conflict has several
      if ((flags & 0x3000) === 0 && data.readUInt32BE(start + 36) > 0)
        found.set(Buffer.from(name, "latin1").toString("utf8"), {
          seconds: data.readUInt32BE(start + 8),
          size: data.readUInt32BE(start + 36),
        });
    }
    return found;
  } catch {
    return undefined;
  }
}

const indexes = (folder: string) => {
  const index = indexAt(folder);
  return index === undefined
    ? undefined
    : { top: index.top, files: entries(index.file) ?? new Map<string, Entry>() };
};

const look = (path: string) => NodeFS.lstatSync(path, { throwIfNoEntry: false });
const bornSince = (stat: NodeFS.Stats, where: WorkRoots) =>
  where.since !== undefined && stat.birthtimeMs >= where.since;

/** Nothing lies there yet, or what the chat put there itself. */
export function isNewSince(path: string, where: WorkRoots): boolean {
  if (/[*?[…]/.test(path)) return false;
  const stat = look(path);
  return stat === undefined || (!stat.isSymbolicLink() && bornSince(stat, where));
}

/** Whether nothing from before the chat is lost for good when what is at `path` goes. */
export function canGo(path: string, where: WorkRoots, follows = false): boolean {
  const roots = [...where.roots, ...where.roots.map(landing)];
  let left = MAX_FILES;
  const known = new Map<string, ReturnType<typeof indexes>>();
  const indexOf = (folder: string) => {
    if (!known.has(folder)) known.set(folder, indexes(folder));
    return known.get(folder);
  };
  const goes = (at: string): boolean => {
    const stat = look(at);
    // a link is not what it leads to
    if (stat === undefined || stat.isSymbolicLink()) return true;
    // below the project: a folder above it can have any name
    const inProject = roots.find((root) => within(at, root));
    const name = inProject === undefined ? "" : `/${NodePath.relative(inProject, at)}`;
    if (MADE_AGAIN.test(name) || bornSince(stat, where)) return true;
    if (--left < 0) return false;
    if (stat.isDirectory())
      return (
        NodePath.basename(at) !== ".git" &&
        NodeFS.readdirSync(at).every((name) => goes(NodePath.join(at, name)))
      );
    if (stat.size === 0) return true;
    const index = indexOf(NodePath.dirname(at));
    const entry = index?.files.get(NodePath.relative(index.top, NodeFS.realpathSync(at)));
    if (entry === undefined) return false;
    return (
      (entry.size === stat.size && entry.seconds === Math.floor(stat.mtimeMs / 1000)) ||
      (where.since !== undefined && stat.mtimeMs >= where.since)
    );
  };
  try {
    return matching(taken(path, follows)).every(goes);
  } catch {
    return false;
  }
}

/** The files a path with `*` in its last part names; a part that only the run knows is the whole folder. */
function matching(path: string): ReadonlyArray<string> {
  const parts = path.split("/");
  const at = parts.findIndex((part) => /[*?[…]/.test(part));
  if (at < 0) return [path];
  const folder = parts.slice(0, at).join("/") || "/";
  if (look(folder) === undefined) return [];
  if (at < parts.length - 1 || /[[…]/.test(parts[at]!)) return [folder];
  return NodeFS.readdirSync(folder)
    .filter((name) => fits(parts[at]!, name))
    .map((name) => NodePath.join(folder, name));
}

/** Whether a folder's repository holds changes from before the chat that are in no commit. */
export function holdsOthersChanges(folder: string, where: WorkRoots): boolean {
  const index = indexes(folder);
  if (index === undefined) return false;
  for (const [name, entry] of index.files) {
    const stat = look(NodePath.join(index.top, name));
    if (
      stat?.isFile() === true &&
      (entry.size !== stat.size || entry.seconds !== Math.floor(stat.mtimeMs / 1000)) &&
      !(where.since !== undefined && stat.mtimeMs >= where.since)
    )
      return true;
  }
  return false;
}

/**
 * In `~/Backups/<project>/<folder>`, made since the chat started and with its ticket's code in its
 * name; `to` is where links lead the path.
 */
export function isOwnBackup(path: string, where: WorkRoots, to = landing(path)): boolean {
  const backups = NodePath.join(where.home, "Backups");
  const [project, folder] = NodePath.relative(backups, path).split("/");
  const ticket = where.own?.ticket;
  if (!within(path, backups) || project === undefined || folder === undefined || !ticket)
    return false;
  const code = new RegExp(`(?<![A-Za-z0-9])${ticket.replace(/[^\w-]/g, "")}(?![0-9])`, "i");
  if (!code.test(folder)) return false;
  const own = NodePath.join(backups, project, folder);
  if (!within(to, landing(own))) return false;
  const stat = look(own);
  return stat === undefined || (!stat.isSymbolicLink() && bornSince(stat, where));
}
