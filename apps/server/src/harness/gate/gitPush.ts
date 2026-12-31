// oxlint-disable effecttsgo/node-builtin-import -- a synchronous reader of git's configuration files, like the SSH one beside it; it runs once per command that reaches a git remote.
// Which repository a command's `git push` goes to, read from git's own files: the owner's hook
// judges what a push contains, not where it goes. Whatever is not plain here is left to the owner.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { GateHit } from "./matcher.ts";
import { readPlain } from "./projectSettings.ts";
import {
  place,
  read,
  split,
  within,
  type Script,
  type Simple,
  type WorkRoots,
} from "./shellText.ts";

export interface Repository {
  /** Its git folder, which all its worktrees share. */
  readonly folder: string;
  /** The address of every remote that a push reaches at that one address and nowhere else. */
  readonly remotes: ReadonlyMap<string, string>;
  /** Nothing leads a push that names no remote elsewhere than to `origin`. */
  readonly originByDefault: boolean;
  /** The copy a command names in a ticket's folder, as `realFolder` gives it. */
  readonly copy?: string;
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
/** The shell's own, and the shortcuts that shell setups add for `cd`. */
const MOVING_PROGRAMS =
  /^(?:pushd|popd|chdir|eval|source|\.|alias|hash|take|mkcd|zi?|ji?|\.{2,}|-|[1-9])$/;
/** They run what follows them as the shell itself, or set the variables they are given. */
const WRAPPERS = /^(?:builtin|command|noglob|nocorrect)$/;
const SETTERS = /^(?:for|select|read|printf)$/;
/** A folder's Claude settings that switch the owner's hooks off or change how its commands run git. */
export const UNDERMINES = /disableAllHooks|\bGIT_[A-Z]|"(?:HOME|PATH|CDPATH|XDG_CONFIG_HOME)"/;

/**
 * Text the owner's hook may split in another way than the shell, and so miss a push in: it takes
 * `echo "# x" && git push` for a comment.
 */
const MISREAD = /[#\\`<>]|[^\S \t\n]|\$[({'"]/;
/** The redirects it reads as the shell does: `2>&1`, `> file`, `2>/dev/null`. */
const PLAIN_REDIRECT = /(?<![;&|()\n])(?:>&\d(?![^\s;|&)])|>>? ?(?=[\w./~$]))/g;

/** A push written out, also one that names its folder. */
const PUSH = /\bgit (?:-C (?:"[^"]*"|'[^']*'|[^\s"']+) )?push\b/;
const PUSH_FLAGS = /^(?:-[uqvn]|--(?:set-upstream|quiet|verbose|dry-run|progress))$/;
const REF = /^[\w@][\w./@-]*(?::\w[\w./@-]*)?$/;

interface Setting {
  readonly section: string;
  readonly name: string;
  readonly value: string;
}

/** The settings of one file, none when there is no such file, or `undefined` when a line is not plain. */
function settings(file: string): ReadonlyArray<Setting> | undefined {
  const text = readPlain(file);
  if (text === undefined) return [];
  // or a value that runs on over the next line
  if (text === null || /\\\r?$/m.test(text)) return undefined;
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

/** The folder whose `.git` git uses in `folder`; `null` when no repository holds it. */
function topOf(folder: string): string | null | undefined {
  for (let at = NodeFS.realpathSync(folder); ; at = NodePath.dirname(at)) {
    if (NodeFS.existsSync(NodePath.join(at, ".git"))) return at;
    // git takes a folder laid out like a bare repository for one
    if (NodeFS.existsSync(NodePath.join(at, "HEAD"))) return undefined;
    if (NodePath.dirname(at) === at) return null;
  }
}

/** A folder without its links, or `undefined` when it is not there. */
export function realFolder(folder: string): string | undefined {
  try {
    return NodeFS.realpathSync(folder);
  } catch {
    return undefined;
  }
}

/** Whether an agent may have made this repository itself: it lies where the agent's commands write. */
export const isAgents = (where: WorkRoots, repository: string): boolean =>
  [...where.roots, where.tempDir, "/tmp"].some((root) =>
    within(repository, realFolder(root) ?? root),
  );

/** A copy lies as deep in the ticket's folder as its repository does in the project's. */
const COPY_DEPTH = 3;

/** The git worktrees in a ticket's folder. Neither a link nor a repository of its own is one. */
export function copiesIn(folder: string, depth = COPY_DEPTH): ReadonlyArray<string> {
  try {
    return NodeFS.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isDirectory()) return [];
      const inner = NodePath.join(folder, entry.name);
      const dot = NodeFS.lstatSync(NodePath.join(inner, ".git"), { throwIfNoEntry: false });
      if (dot !== undefined) return dot.isFile() ? [inner] : [];
      return depth > 1 ? copiesIn(inner, depth - 1) : [];
    });
  } catch {
    return [];
  }
}

/**
 * The git folder of the worktree that holds `folder`, the one all its worktrees share, and the
 * `.git` that leads there. Throws when unclear.
 */
function gitFolders(folder: string) {
  const at = topOf(folder);
  if (at === undefined || at === null) return undefined;
  const dot = NodePath.join(at, ".git");
  // a worktree's or a submodule's `.git` is a file that names the folder
  const own = NodeFS.statSync(dot).isDirectory()
    ? dot
    : NodePath.resolve(at, /^gitdir: (.+)$/m.exec(readPlain(dot)!)![1]!.trim());
  const shared = NodePath.join(own, "commondir");
  const common = NodeFS.realpathSync(
    NodeFS.existsSync(shared) ? NodePath.resolve(own, readPlain(shared)!.trim()) : own,
  );
  return { dot, own, common };
}

/** Settings that name no program and lead git to no other settings. */
const PLAIN_SETTING =
  /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)|remote\..+\.(?:url|fetch|prune|tagopt|gh-resolved)|branch\..+\.(?:remote|merge|rebase|gh-merge-base|vscode-merge-base)|submodule\..+\.(?:url|active|branch)|submodule\.active|lfs\.repositoryformatversion|user\.(?:name|email))$/s;
/**
 * The address of a repository's `origin` without a sign-in, and what makes git run more in it than
 * git itself brings: a setting or a hook by its name, never by its value. Read from its files: no
 * git goes in to say it.
 */
export function plainRepository(folder: string): {
  readonly remote: string | null;
  readonly runs: string | null;
} {
  const dot = NodePath.join(folder, ".git");
  try {
    if (!NodeFS.lstatSync(dot).isDirectory()) return { remote: null, runs: ".git" };
    const all = settings(NodePath.join(dot, "config"));
    if (all === undefined) return { remote: null, runs: "config" };
    const isAddress = ({ section, name }: Setting) =>
      section.startsWith("remote.") && name === "url";
    const own = all.find(
      (setting) =>
        !PLAIN_SETTING.test(`${setting.section}.${setting.name}`) ||
        (isAddress(setting) && !ADDRESS.test(setting.value)),
    );
    const hooks = NodePath.join(dot, "hooks");
    const hook = NodeFS.existsSync(hooks)
      ? NodeFS.readdirSync(hooks).find((name) => !name.endsWith(".sample"))
      : undefined;
    const [origin, ...more] = all.filter(
      (setting) => isAddress(setting) && setting.section === "remote.origin",
    );
    const isOne = origin !== undefined && more.length === 0 && ADDRESS.test(origin.value);
    return {
      remote: isOne ? origin.value.replace(/^(\w+:\/\/)[^/@]*@/u, "$1") : null,
      runs:
        own !== undefined
          ? `${own.section}.${own.name}`
          : hook !== undefined
            ? `hooks/${hook}`
            : (["config.worktree", "commondir"].find((name) =>
                NodeFS.existsSync(NodePath.join(dot, name)),
              ) ?? null),
    };
  } catch {
    return { remote: null, runs: ".git" };
  }
}

/** What is checked out in `folder`, and which branch its remote calls the main one. */
export function headAt(folder: string) {
  const branch = (file: string, below: string) => {
    const ref = /^ref: (.+)$/m.exec(readPlain(file) ?? "")?.[1]?.trim();
    return ref?.startsWith(below) ? ref.slice(below.length) : undefined;
  };
  try {
    const git = gitFolders(folder);
    if (git === undefined) return undefined;
    const main = NodePath.join(git.common, "refs/remotes/origin/HEAD");
    return {
      repository: git.common,
      own: git.own,
      dot: git.dot,
      branch: branch(NodePath.join(git.own, "HEAD"), "refs/heads/"),
      main: branch(main, "refs/remotes/origin/"),
    };
  } catch {
    return undefined;
  }
}

/** The repository git works on when it stands in `folder`, or `undefined` when that is not plain. */
export function repositoryAt(folder: string, home: string): Repository | undefined {
  try {
    const git = gitFolders(folder);
    if (git === undefined) return undefined;
    const { own, common } = git;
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
    const originByDefault = all.every(
      ({ section, name, value }) =>
        value === "origin" ||
        !(section.startsWith("branch.") ? /^(?:push)?remote$/ : /^pushdefault$/).test(name),
    );
    return { folder: common, remotes, originByDefault };
  } catch {
    return undefined;
  }
}

const NAMED =
  /^(?:(?:https?|ssh):\/\/(?:[^\s/@?#\\]*@)?(\w[\w.-]*)(?::\d+)?\/|(?:[\w.-]+@)?(\w[\w.-]*):)\/*([\w.~+@%/-]+?)(?:\.git)?\/*(?:[?#].*)?$/s;
/** An address as the owner reads it: `github.com/team/shop`, without its sign-in, port and ending. */
function repositoryName(address: string): string | undefined {
  const [, byUrl, byShell, path] = NAMED.exec(address) ?? [];
  return path === undefined ? undefined : `${(byUrl ?? byShell)!.toLowerCase()}/${path}`;
}

/** Text that may lead a remote's name elsewhere than git's files say before the command runs. */
const LEADS_AWAY =
  /\b(?:remote|url|branch|include(?:if)?)\.|pushdefault|\bgit\b[^;&|\n]*\s(?:remote|config)\s/i;
/**
 * The server and the repository a `git` hit goes to, for the owner; no server when that is not
 * certain, as a remote's short name says nothing.
 */
export function ledTo(hit: GateHit, command: string, repository: Repository | undefined): GateHit {
  if (hit.tool !== "git" || hit.host === null) return hit;
  if (hit.address !== undefined) return { ...hit, host: repositoryName(hit.address) ?? hit.host };
  const address = repository?.remotes.get(hit.host);
  const name = address === undefined ? undefined : repositoryName(address);
  const certain =
    !LEADS_AWAY.test(command) && (hit.byDefault !== true || repository?.originByDefault === true);
  return { ...hit, host: certain && name !== undefined ? `${name} (${hit.host})` : null };
}

/** The folder `git -C <folder> push` names: `null` when it names none, `undefined` when that is unclear. */
const pushFolder = ({ words }: Simple) =>
  !words.includes("-C") ? null : words[1] === "-C" && words[3] === "push" ? words[2] : undefined;
const isPush = ({ words }: Simple) => words[0] === "git" && words.includes("push");

/**
 * The one copy a command pushes from: `cd <copy> && … && git push`, where no push runs unless the
 * `cd` worked, or `git -C <copy> push`, where only git runs before it.
 */
function namedCopy({ commands }: Script, cwd: string): string | undefined {
  const last = commands.findLastIndex(isPush);
  const before = commands.slice(0, Math.max(last, 0));
  const [folder, ...others] = new Set(commands.filter(isPush).map(pushFolder));
  if (folder === undefined || others.length > 0) return undefined;
  const [first] = before;
  const byShell =
    first?.words.length === 2 &&
    first.words[0] === "cd" &&
    first.after === "&&" &&
    before.every(({ after }) => after === "&&" || after === "|");
  const byGit = before.every(({ words }) => words[0] === "git");
  const word = folder === null ? (byShell ? first.words[1]! : "") : byGit ? folder : "";
  // a `~` may stand in quotes, and `..` after a link leads git and the shell to different folders
  if (word.startsWith("~") || word.split("/").includes("..")) return undefined;
  const copy = realFolder(NodePath.resolve(cwd, word));
  // `.` and a link by another name do not say which copy it is
  return copy !== undefined && NodePath.basename(copy) === NodePath.basename(word)
    ? copy
    : undefined;
}

/**
 * The one repository the command's own git works on, or `undefined` when its text leaves a doubt.
 * `folder` is the session's: where that is no repository, the command may name a copy in it.
 */
export function repositoryOf(
  command: string,
  where: WorkRoots,
  folder: string,
): Repository | undefined {
  const [script, ...lines] = read(command);
  if (script === undefined || lines.length > 0 || MOVES_GIT.test(command)) return undefined;
  const real = realFolder(folder);
  const copy =
    real !== undefined && topOf(real) === null ? namedCopy(script, where.cwd) : undefined;
  const repository = repositoryAt(copy ?? where.cwd, where.home);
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
      (WRAPPERS.test(program) && args.some((arg) => MOVING_PROGRAMS.test(arg))) ||
      (SETTERS.test(program) && args.some((arg) => MOVING_NAMES.test(arg))) ||
      assigned.some(({ name }) => MOVING_NAMES.test(name))
    )
      return undefined;
    if (copy !== undefined) {
      if (program === "cd" && simple !== script.commands[0]) return undefined;
      continue;
    }
    if (isPush(simple) && pushFolder(simple) !== null) return undefined;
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
  return copy === undefined ? repository : { ...repository, copy };
}

/** The owner's hook finds every push that stands in this text as a command of its own. */
export const hookReads = (command: string) =>
  PUSH.test(command) && !MISREAD.test(command.replace(PLAIN_REDIRECT, ""));

/**
 * A plain `git push` or `git -C <folder> push` of branches or a tag, by name, to `origin`. Another
 * remote may be someone else's repository: a fork's `upstream` is.
 */
export function pushesOrigin(simple: Simple): boolean {
  const [program, ...told] = simple.words;
  const [push, ...args] = told[0] === "-C" ? told.slice(2) : told;
  const [remote, ...refs] = args.filter((arg) => !PUSH_FLAGS.test(arg));
  return (
    program === "git" &&
    push === "push" &&
    remote === "origin" &&
    refs.length > 0 &&
    refs.every((ref) => REF.test(ref))
  );
}
