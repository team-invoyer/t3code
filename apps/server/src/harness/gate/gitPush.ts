// oxlint-disable effecttsgo/node-builtin-import -- a synchronous reader of git's configuration files, like the SSH one beside it; it runs once per command that reaches a git remote.
// Which repository a command's `git push` goes to, read from git's own files: the owner's hook
// judges what a push contains, not where it goes. Whatever is not plain here is left to the owner.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { gateHits, isWrapper, type GateHit } from "./matcher.ts";
import { readPlain } from "./projectSettings.ts";
import {
  place,
  plain,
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
  /** That copy is a worktree of the session's own repository, such as the one of its coding session. */
  readonly isSibling?: boolean;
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
  /^(?:pushd|popd|chdir|eval|source|\.|trap|alias|hash|take|mkcd|zi?|ji?|\.{2,}|-|[1-9])$/;
/** They run what follows them as the shell itself, or set the variables they are given. */
const WRAPPERS = /^(?:builtin|command|noglob|nocorrect)$/;
const SETTERS =
  /^(?:for|select|read|printf|print|getopts|set|let|integer|float|vared|mapfile|readarray|zstyle|zparseopts)$/;
/** They set each name they are given, also one that only the run says. */
const SETS_ALL = /^(?:read|getopts|let|integer|float|vared|mapfile|readarray)$/;
/** They print or read what they are given, and set nothing: `git add PATH`, `grep HOME= x`. */
const SETS_NOTHING = /^(?:git|echo|cd|grep|rg|ls|cat)$/;
/** Their words can be arithmetic, which assigns: `let 'a=1,HOME=5'`. */
const COUNTS = /^(?:let|integer|float|\[\[|printf|print)$/;
const NAMES = String.raw`(?:HOME|PATH|CDPATH|XDG_CONFIG_HOME|SSH_\w+|(?:https?|all|no)_proxy|(?:HTTPS?|ALL|NO)_PROXY)`;
/** zsh keeps `PATH` in `path` too. */
const TIED = `(?:${NAMES}|path|cdpath)`;
/** An assignment behind a name: `=`, `+=`, `:=`, `::=`, also to a part of it. */
const ASSIGNS = String.raw`(?!\w)(?:\[[^\]]*\])?\s*(?::{0,2}|\+)=(?!=)`;
const ALONE = String.raw`(?<![\w$./\u0002\u0003-])`;
/** A word that is one of the names, or starts with it and assigns: `-vHOME`, `{HOME,x}=/tmp`, `HOME[1,-1]=/tmp`. */
const NAMING_WORD = new RegExp(
  String.raw`^(?:-[A-Za-z]+)?${NAMES}(?:$|${ASSIGNS})|^\{(?:[^{}\s]*,)?${NAMES}[,}]|^\w+\[.*${ALONE}${NAMES}${ASSIGNS}`,
  "s",
);
const NAME = new RegExp(`^${NAMES}$`);
const COUNTED = new RegExp(`${ALONE}${NAMES}${ASSIGNS}`);
/** An expansion that assigns: `${HOME::=/tmp}`, `$[HOME=5]`, and `${(P)name::=/tmp}` to a name that only the run says. */
const EXPANDED = new RegExp(
  String.raw`[$\u0003](?:\{[^}]*?|\[[^\]]*?)${ALONE}${TIED}${ASSIGNS}|[$\u0003]\{\([^)]*P[^)]*\)\w+:{0,2}=`,
  "s",
);
/** The same in `((…))` and `$((…))`, which the shell's words do not show. */
const ARITHMETIC = new RegExp(`${ALONE}${TIED}${ASSIGNS}`);
const counts = (command: string) => {
  const at = command.indexOf("((");
  return at >= 0 && ARITHMETIC.test(command.slice(at).replace(/['"\\]/g, ""));
};
/** `read HOME`, and `read "$name"` or `printf -v "$name"`, where only the run says which it sets. */
const setsMoving = (words: ReadonlyArray<string>) => {
  const [setter = "", ...args] = words.slice(words.findIndex((word) => !WRAPPERS.test(word)));
  // `print -r -v name`
  const option = args.findIndex((arg) => !/^-[A-Za-uw-z]+$/.test(arg));
  const [first = "", second = ""] = args.slice(Math.max(option, 0));
  const names = SETS_ALL.test(setter)
    ? args.map((arg) => arg.split("=")[0]!)
    : /^-\w*v/.test(first)
      ? [first, second]
      : [];
  return (
    (SETTERS.test(setter) &&
      (args.some((arg) => MOVING_NAMES.test(arg.replace(/^(?:-v|\w*\+?:=)/, ""))) ||
        names.some((name) => /[$\u0000\u0003]/.test(name)))) ||
    (!SETS_NOTHING.test(setter) && [setter, ...args].some((word) => NAMING_WORD.test(word))) ||
    (COUNTS.test(setter) && args.some((arg) => COUNTED.test(arg)))
  );
};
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

/** The main folder of the repository that `folder` is a worktree of, or `undefined`. */
export function mainFolderOf(folder: string): string | undefined {
  try {
    const git = gitFolders(folder);
    return git === undefined || git.own === git.common || NodePath.basename(git.common) !== ".git"
      ? undefined
      : NodePath.dirname(git.common);
  } catch {
    return undefined;
  }
}

/** Git's list of the files it holds in the repository of `folder`, and that repository's top folder. */
export function indexAt(folder: string) {
  try {
    const git = gitFolders(folder);
    return git && { top: NodePath.dirname(git.dot), file: NodePath.join(git.own, "index") };
  } catch {
    return undefined;
  }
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

/** The settings of these files and of the home folder, or `undefined` when one is not plain. */
function settingsOf(
  files: ReadonlyArray<string>,
  home: string,
): ReadonlyArray<Setting> | undefined {
  const all: Array<Setting> = [];
  for (const file of [
    ...files,
    NodePath.join(home, ".gitconfig"),
    NodePath.join(home, ".config/git/config"),
  ]) {
    const some = settings(file);
    if (some === undefined) return undefined;
    all.push(...some);
  }
  return all;
}

/** The settings of the repository that holds `folder`. Throws when unclear. */
function inEffect(folder: string, home: string): ReadonlyArray<Setting> | undefined {
  const git = gitFolders(folder);
  if (git === undefined) return undefined;
  return settingsOf(
    [NodePath.join(git.common, "config"), NodePath.join(git.own, "config.worktree")],
    home,
  );
}

/** The repository git works on when it stands in `folder`, or `undefined` when that is not plain. */
export function repositoryAt(folder: string, home: string): Repository | undefined {
  try {
    const common = gitFolders(folder)?.common;
    const all = inEffect(folder, home);
    if (common === undefined || all === undefined) return undefined;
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
  /^(?:(?:https?|ssh|git):\/\/(?:[^\s/@?#\\]*@)?(\w[\w.-]*)(?::\d+)?\/|(?:[\w.-]+@)?(\w[\w.-]*):)\/*(?=[^/])([^?#]*)/;
/** An address as the owner reads it: `github.com/team/shop`, without its sign-in, port and ending. */
export function repositoryName(address: string): string | undefined {
  const [, byUrl, byShell, given = ""] = NAMED.exec(address) ?? [];
  const path = given.replace(/(?<!\/)\/+$/, "").replace(/(?<=.)\.git$/, "");
  return !/^[\w.~+@%/-]+$/.test(path) ? undefined : `${(byUrl ?? byShell)!.toLowerCase()}/${path}`;
}

/** Whether the text or what the shell makes of it says so: quotes may split a word in the text. */
const says = (rule: RegExp, command: string, { commands }: Script) =>
  rule.test(command) || commands.some(({ words }) => rule.test(words.map(plain).join(" ")));

/** What the text says of git's own folder, settings or home, wherever it stands. */
const saysMoved = (command: string, script: Script) =>
  says(MOVES_GIT, command, script) || counts(command);

/** Whether a command may change where git stands or what it reads, other than by a plain `cd`. */
function moves(simple: Simple): boolean {
  const { assigned, command: words } = split(simple.words);
  const [program = "", ...args] = words;
  return (
    simple.later ||
    /[$\u0000-\u0003]/.test(program) ||
    MOVING_PROGRAMS.test(program) ||
    // `builtin cd x`
    args.includes("cd") ||
    (WRAPPERS.test(program) && args.some((arg) => MOVING_PROGRAMS.test(arg))) ||
    setsMoving(words) ||
    // `typeset -n x=HOME` makes `x` another name for it
    assigned.some(({ name, value }) => MOVING_NAMES.test(name) || NAME.test(value)) ||
    [...simple.words, ...simple.redirects.map(({ target }) => target), ...simple.bodies].some(
      (text) => EXPANDED.test(text),
    )
  );
}

/** Where a command's own git stands in its words, behind what the matcher unwraps too: `nohup git push`. */
const gitAt = (command: ReadonlyArray<string>) =>
  command[0] === "git" ? 0 : isWrapper(command[0] ?? "") ? command.indexOf("git") : -1;
/** A wrapper with options of its own may lead its git to another folder: `env -C x git push`. */
const isLed = ({ words }: Simple) => {
  const { command } = split(words);
  return command.slice(0, Math.max(gitAt(command), 0)).some((word) => word.startsWith("-"));
};

/** What a command can say that leads a remote's name or an address elsewhere than it reads. */
const LEADS_AWAY =
  /\b(?:remote|url|branch|http|include(?:if)?)\.|\bcore\.(?:sshcommand|gitproxy)|pushdefault|templatedir|--(?:template|exec-path|work-tree)|\bgit\b(?:(?!\bgit\b)[^;&|\n])*\s(?:remote|config)\s/i;
/** Another program sets one of git's own variables for it: `env HOME=x git push`. */
const hands = (word: string) => word.includes("=") && MOVING_NAMES.test(word.split("=")[0]!);
const REACHES = /^(?:push|fetch|pull|clone|ls-remote)$/;
const LOOPS = /^(?:for|while|until|select)$/;

/** They write more words behind the command they run, so its own do not say where it goes. */
const ADDS_WORDS = /(?:^|\/)(?:xargs|find|parallel)$/i;
const isWhole = ({ words }: Simple) => {
  const { command } = split(words);
  const at = gitAt(command);
  return at >= 0 && !command.slice(0, at).some((word) => ADDS_WORDS.test(word));
};

/** Every git that reaches a server stands in the text as a command of its own, and nothing there leads it away. */
function isPlain(command: string): boolean {
  const [script, ...lines] = read(command);
  return (
    script !== undefined &&
    lines.length === 0 &&
    !says(LEADS_AWAY, command, script) &&
    !script.commands.some(({ words }) => split(words).command.some(hands)) &&
    // what is left is in another command's text, such as `sh -c '…'`
    !gateHits(command, isWhole).some(({ tool }) => tool === "git")
  );
}

/** Whether git, in every folder it may stand in, takes this address as it is written. */
function takes(address: string, command: string, where: WorkRoots): boolean {
  const [script] = read(command);
  if (script === undefined || saysMoved(command, script)) return false;
  const { commands, subs } = script;
  const reaches = commands.findLastIndex(
    ({ words }) => words.includes("git") && words.some((word) => REACHES.test(word)),
  );
  // what follows the last one is too late, unless it comes round again
  const isLoop = commands.some(({ words }) => words.some((word) => LOOPS.test(word)));
  const folders = [where.cwd];
  for (const simple of isLoop ? commands : commands.slice(0, reaches + 1)) {
    const [program, ...args] = split(simple.words).command;
    if (moves(simple) || (args.includes("-C") && simple.words.includes("git"))) return false;
    if (isLed(simple) && args.some((arg) => REACHES.test(arg))) return false;
    if (program !== "cd") continue;
    const cwd = simple.sure && folders.length === 1 ? where.cwd : undefined;
    const target =
      args.length > 1 ? undefined : place(args[0] ?? "~", subs, { where, cwd, vars: new Map() });
    if (target === undefined) return false;
    folders.push(target);
  }
  return folders.every((folder) => {
    try {
      const all =
        topOf(folder) === null ? settingsOf([], where.home) : inEffect(folder, where.home);
      return (
        all?.every(
          ({ section, name }) =>
            !REDIRECTS.test(`${section}.${name}`) && section !== `remote.${address}`,
        ) === true
      );
    } catch {
      return false;
    }
  });
}

/**
 * Names the server and the repository a `git` hit of this command goes to, for the owner; no server
 * when that is not certain, as neither a remote's short name nor an address says it alone.
 */
export function ledTo(
  command: string,
  repository: Repository | undefined,
  where: WorkRoots | undefined,
): (hit: GateHit) => GateHit {
  const plainly = isPlain(command);
  return (hit) => {
    if (hit.tool !== "git" || hit.host === null) return hit;
    if (hit.address !== undefined) {
      const certain = plainly && where !== undefined && takes(hit.address, command, where);
      return { ...hit, host: certain ? (repositoryName(hit.address) ?? hit.host) : null };
    }
    const address = repository?.remotes.get(hit.host);
    const name = address === undefined ? undefined : repositoryName(address);
    const certain = plainly && (hit.byDefault !== true || repository?.originByDefault === true);
    return { ...hit, host: certain && name !== undefined ? `${name} (${hit.host})` : null };
  };
}

/** The folder `git -C <folder> push` names: `null` when it names none, `undefined` when that is unclear. */
const pushFolder = (simple: Simple) => {
  const { words } = simple;
  if (!words.includes("-C")) return isLed(simple) ? undefined : null;
  return words[0] === "git" && words[1] === "-C" && words[3] === "push" ? words[2] : undefined;
};
const isPush = ({ words }: Simple) => gitAt(split(words).command) >= 0 && words.includes("push");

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
  if (script === undefined || lines.length > 0 || saysMoved(command, script)) return undefined;
  const real = realFolder(folder);
  const named = real === undefined ? undefined : namedCopy(script, where.cwd);
  const isSibling =
    real !== undefined &&
    named !== undefined &&
    topOf(real) !== null &&
    isWorktreeOf(named, real, where);
  const copy = isSibling || (real !== undefined && topOf(real) === null) ? named : undefined;
  const repository = repositoryAt(copy ?? where.cwd, where.home);
  if (repository === undefined) return undefined;
  let moved = false;
  for (const simple of script.commands) {
    if (moves(simple)) return undefined;
    const [program = "", ...args] = split(simple.words).command;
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
  if (copy === undefined) return repository;
  return { ...repository, copy, ...(isSibling ? { isSibling } : {}) };
}

/** A worktree that the app made for a session of this project, from the repository in `folder`. */
function isWorktreeOf(named: string, folder: string, where: WorkRoots): boolean {
  const worktrees = where.roots[1] === undefined ? undefined : realFolder(where.roots[1]);
  if (worktrees === undefined || named === worktrees || !within(named, worktrees)) return false;
  const [own, main] = [headAt(named), headAt(folder)];
  return (
    own !== undefined &&
    main !== undefined &&
    own.repository === main.repository &&
    own.dot === NodePath.join(named, ".git")
  );
}

/** Whether every push of a command sends the branch that stands in `copy`, under its own name, and it is the ticket's. */
export function pushesItsTicket(
  command: string,
  copy: string | undefined,
  ticket: string | null,
): boolean {
  const branch = copy === undefined ? undefined : headAt(copy)?.branch;
  if (branch === undefined || ticket === null || !/^[\w-]+$/.test(ticket)) return false;
  if (!new RegExp(`(?<![A-Za-z0-9])${ticket}(?![0-9])`, "i").test(branch)) return false;
  return read(command).every(({ commands }) =>
    commands.filter(isPush).every(({ words }) => {
      const given = words.slice(words.indexOf("push") + 1).filter((arg) => !PUSH_FLAGS.test(arg));
      return given.length === 2 && given[1] === branch;
    }),
  );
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
