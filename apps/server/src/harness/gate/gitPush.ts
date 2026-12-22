// oxlint-disable effecttsgo/node-builtin-import -- a synchronous reader of git's configuration files, like the SSH one beside it; it runs once per command that reaches a git remote.
// Which repository a command's `git push` goes to, read from git's own files: the owner's hook
// judges what a push contains, not where it goes. Whatever is not plain here is left to the owner.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { place, read, split, type Simple, type WorkRoots } from "./shellText.ts";

export interface Repository {
  /** Its git folder, which all its worktrees share. */
  readonly folder: string;
  /** The address of every remote that a push reaches at that one address and nowhere else. */
  readonly remotes: ReadonlyMap<string, string>;
}

/** Settings that send a push elsewhere than the remote's address says, or send more with it. */
const REDIRECTS =
  /^(?:(?:include|includeif|url)\.|core\.(?:sshcommand|gitproxy)$|http\.(?:.*\.)?(?:proxy|curloptresolve)$|push\.recursesubmodules$|submodule\.recurse$)/s;
/** What a remote may say beside its address and still be plain. */
const HARMLESS = /^(?:url|fetch|prune|tagopt|gh-resolved)$/;
/** `https://host/x`, `ssh://git@host/x` or `git@host:x`; the host is the group. */
const ADDRESS = /^(?:(?:https?|ssh):\/\/(?:[^\s/@?#\\]*@)?|[\w.-]+@)(\w[\w.-]*)[:/][^\s"\\#;]*$/;

/** What could lead the command's own git astray: its folder or settings, another home or another git. */
const MOVES_GIT = /(?:^|[\s/'"=(])\.git(?![\w-])|gitconfig|\bGIT_[A-Z]|--git-/;
const MOVING_NAMES = /^(?:HOME|PATH|CDPATH|XDG_CONFIG_HOME|SSH_\w+|\w+_proxy)$/i;
const MOVING_PROGRAMS = /^(?:pushd|popd|chdir|eval|source|\.|alias|hash)$/;
/** A folder's Claude settings that switch the owner's hooks off or change how its commands run git. */
export const UNDERMINES = /disableAllHooks|\bGIT_[A-Z]|"(?:HOME|PATH|XDG_CONFIG_HOME)"/;

/**
 * Text the owner's hook may split in another way than the shell, and so miss a push in: it takes
 * `echo "# x" && git push` for a comment.
 */
const MISREAD = /[#\\`<>]|[^\S \t\n]|\$[({'"]/;
/** The redirects it reads as the shell does: `2>&1`, `> file`, `2>/dev/null`. */
const PLAIN_REDIRECT = /(?<![;&|()\n])(?:>&\d(?![^\s;|&)])|>>? ?(?=[\w./~$]))/g;

const PUSH_FLAGS = /^(?:-[uqvn]|--(?:set-upstream|quiet|verbose|dry-run|progress))$/;
const REMOTE = /^\w[\w.-]*$/;
const REF = /^[\w@][\w./@-]*(?::\w[\w./@-]*)?$/;

interface Setting {
  readonly section: string;
  readonly name: string;
  readonly value: string;
}

/** The settings of one file, none when there is no such file, or `undefined` when a line is not plain. */
function settings(file: string): ReadonlyArray<Setting> | undefined {
  if (!NodeFS.existsSync(file)) return [];
  const text = NodeFS.readFileSync(file, "utf8");
  // a value that runs on over the next line
  if (/\\\r?$/m.test(text)) return undefined;
  const found: Array<Setting> = [];
  let section = "";
  for (const raw of text.split("\n")) {
    const header = /^\s*\[([\w.-]+)(?:\s+"([^"\\]*)")?\](.*)$/.exec(raw);
    if (header !== null)
      section = `${header[1]!.toLowerCase()}${header[2] === undefined ? "" : `.${header[2]}`}`;
    const line = (header === null ? raw : header[3]!).trim();
    if (line === "" || /^[#;]/.test(line)) continue;
    const setting = /^([A-Za-z][\w-]*)\s*(?:=\s*(.*))?$/.exec(line);
    if (setting === null) return undefined;
    found.push({ section, name: setting[1]!.toLowerCase(), value: setting[2] ?? "" });
  }
  return found;
}

/** The repository git works on when it stands in `folder`, or `undefined` when that is not plain. */
export function repositoryAt(folder: string, home: string): Repository | undefined {
  try {
    let at = NodeFS.realpathSync(folder);
    while (!NodeFS.existsSync(NodePath.join(at, ".git"))) {
      // git takes a folder laid out like a bare repository for one
      if (NodeFS.existsSync(NodePath.join(at, "HEAD")) || NodePath.dirname(at) === at)
        return undefined;
      at = NodePath.dirname(at);
    }
    const dot = NodePath.join(at, ".git");
    // a worktree's or a submodule's `.git` is a file that names the folder
    const own = NodeFS.statSync(dot).isDirectory()
      ? dot
      : NodePath.resolve(at, /^gitdir: (.+)$/m.exec(NodeFS.readFileSync(dot, "utf8"))![1]!.trim());
    const shared = NodePath.join(own, "commondir");
    const common = NodeFS.realpathSync(
      NodeFS.existsSync(shared)
        ? NodePath.resolve(own, NodeFS.readFileSync(shared, "utf8").trim())
        : own,
    );
    const all: Array<Setting> = [];
    for (const file of [
      NodePath.join(common, "config"),
      NodePath.join(own, "config.worktree"),
      NodePath.join(home, ".gitconfig"),
      NodePath.join(home, ".config/git/config"),
    ]) {
      const some = settings(file);
      if (some === undefined) return undefined;
      all.push(...some);
    }
    const remotes = new Map<string, string>();
    if (!all.some(({ section, name }) => REDIRECTS.test(`${section}.${name}`)))
      for (const section of new Set(all.map((setting) => setting.section))) {
        const says = all.filter((setting) => setting.section === section);
        const [address, ...more] = says.filter(({ name }) => name === "url");
        if (
          section.startsWith("remote.") &&
          address !== undefined &&
          more.length === 0 &&
          ADDRESS.test(address.value) &&
          says.every(({ name }) => HARMLESS.test(name))
        )
          remotes.set(section.slice("remote.".length), address.value);
      }
    return { folder: common, remotes };
  } catch {
    return undefined;
  }
}

/** The server an address names. */
export const serverOf = (address: string) => ADDRESS.exec(address)?.[1]?.toLowerCase();

/** The one repository the command's own git works on, or `undefined` when its text leaves a doubt. */
export function repositoryOf(command: string, where: WorkRoots): Repository | undefined {
  const [script, ...lines] = read(command);
  if (script === undefined || lines.length > 0 || MOVES_GIT.test(command)) return undefined;
  const repository = repositoryAt(where.cwd, where.home);
  if (repository === undefined) return undefined;
  let moved = false;
  for (const simple of script.commands) {
    const { assigned, command: words } = split(simple.words);
    const [program = "", ...args] = words;
    if (
      simple.later ||
      /[$\u0000-\u0003]/.test(program) ||
      MOVING_PROGRAMS.test(program) ||
      // `builtin cd x`
      args.includes("cd") ||
      assigned.some(({ name }) => MOVING_NAMES.test(name))
    )
      return undefined;
    if (program !== "cd") continue;
    // a relative folder is known only while the shell has not moved
    const cwd = simple.sure && !moved ? where.cwd : undefined;
    const target = place(args[0] ?? "~", script.subs, { where, cwd, vars: new Map() });
    moved = true;
    if (
      args.length > 1 ||
      target === undefined ||
      repositoryAt(target, where.home)?.folder !== repository.folder
    )
      return undefined;
  }
  return repository;
}

/** The owner's hook finds every push that stands in this text as a command of its own. */
export const hookReads = (command: string) =>
  command.includes("git push") && !MISREAD.test(command.replace(PLAIN_REDIRECT, ""));

/** A plain `git push` of branches or a tag, by name, to one of these remotes. */
export function pushesTo(simple: Simple, remotes: ReadonlySet<string>): boolean {
  const [program, push, ...args] = simple.words;
  const [remote = "", ...refs] = args.filter((arg) => !PUSH_FLAGS.test(arg));
  return (
    program === "git" &&
    push === "push" &&
    REMOTE.test(remote) &&
    remotes.has(remote) &&
    refs.length > 0 &&
    refs.every((ref) => REF.test(ref))
  );
}
