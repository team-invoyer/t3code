// oxlint-disable effecttsgo/node-builtin-import -- path arithmetic on a command's text; it asks the disk only where links lead.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { branchChange } from "./branches.ts";
import { CODE, strings, TAKEN } from "./inlineCode.ts";
import { isLocal, options, SSH_VALUE_OPTIONS } from "./matcher.ts";
import {
  deletable,
  filledIn,
  given,
  inside,
  interpreted,
  isDevice,
  lookup,
  marks,
  MAX_DEPTH,
  MAX_READS,
  MAX_VALUE,
  place,
  plain,
  printed,
  read,
  SHELLS,
  split,
  SPLIT_DOLLAR,
  within,
  type Simple,
  type State,
  type WorkRoots,
} from "./shellText.ts";

// What a command plainly changes outside the session's folder, its project's worktrees and temp
// folders: the owner is asked about it. A target that cannot be worked out counts only where the
// shell itself deletes, and a program that is not listed here (a package manager with its caches)
// is not judged.

export interface OutsideChange {
  /** `undefined`: something is deleted, and what cannot be worked out. */
  readonly path: string | undefined;
  readonly deletes: boolean;
  /** The project, a worktrees or a temp folder itself, not something outside them. */
  readonly root?: boolean;
  /** The card's words for a change that is no file. */
  readonly says?: string;
  /** Not even the owner allows it on a card: what the chat is told instead. */
  readonly never?: string;
}

const SENDS_ELSEWHERE = "It changes where git sends this project's code.";
/** The values of git's own options, which stand before its command: `git -c a.b=c remote …`. */
const GIT_VALUES = String.raw`(?:[^\s=/.]*[=/.]\S* )*`;
/** The options of `git config` that take the word behind them. */
const CONFIG_VALUES = /^(?:-f|--(?:file|blob|type|default|comment|value|url))$/;
/** The settings that say where a push goes; an alias can be a push itself. */
const GIT_ADDRESS = String.raw`(?:(?:remote|url|include|includeif|alias)\.|core\.(?:sshcommand|gitproxy)\b)`;
const IS_ADDRESS = new RegExp(`^${GIT_ADDRESS}`, "i");

/**
 * What plainly changes something that is no file: the program, what it is told, and the card's words.
 * What it is told reads as its words first, then its options: `gh pr merge 3 --squash`.
 */
const ACTS: ReadonlyArray<readonly [program: RegExp, told: RegExp, says: string]> = [
  [/^gh$/, /^pr merge\b/, "It merges a pull request."],
  [/^gh$/, /^[\w-]+ delete\b/, "It deletes something on GitHub."],
  [/^gh$/, /^gist (create|edit)\b/, "It publishes files as a gist on GitHub."],
  [/^gh$/, /^repo create\b/, "It creates a repository on GitHub."],
  [
    /^gh$/,
    /^repo (edit|rename|archive|unarchive)\b/,
    "It changes a repository's settings on GitHub.",
  ],
  [/^gh$/, /^workflow (run|enable|disable)\b/, "It runs or changes a workflow on GitHub."],
  [/^gh$/, /^release (create|edit|upload)\b/, "It publishes or changes a release on GitHub."],
  [/^gh$/, /^(secret|variable) (set|remove)\b/, "It changes secrets or variables on GitHub."],
  [
    /^gh$/,
    /^api\b.*(\s|--method=|-X)(POST|PUT|PATCH|DELETE)\b/is,
    "It changes something on GitHub.",
  ],
  // fields make it a POST, unless it says GET; a GraphQL query is one that only reads
  [
    /^gh$/,
    /^api (?!graphql\b)(?!.*\bGET\b).*\s(-[fF]|--(raw-)?field\b|--input\b)/s,
    "It changes something on GitHub.",
  ],
  [/^gh$/, /^api graphql\b.*\bmutation\b/s, "It changes something on GitHub."],
  // `--dry-run` only tries, unless it is told `false`
  [
    /^(npm|pnpm|yarn|bun|cargo|uv|poetry|deno)$/,
    /^(npm )?(un)?publish\b(?!(?!.*\bfalse\b).*\s--dry-run(\s|$))/s,
    "It publishes or withdraws a package.",
  ],
  [/^(gem|cargo)$/, /^(push|yank)\b/, "It publishes or withdraws a package."],
  [/^(twine|python[0-9.]*)$/, /^(twine )?upload( |$)/, "It publishes or withdraws a package."],
  [
    /^(docker|podman)$/,
    /^((image |manifest |compose (?!.*\b(exec|run)\b)(\S+ )*)?push\b|(buildx )?build\b.*\s--push\b)/s,
    "It publishes a container image.",
  ],
  [/^crontab$/, /^/, "It changes your scheduled jobs."],
  [
    /^launchctl$/,
    /^(boot|load|unload|remove|submit|start|stop|kill|kickstart|enable|disable|setenv|unsetenv|reboot)/,
    "It changes background services on this Mac.",
  ],
  [/^defaults$/, /^(write|delete|rename|import)\b/, "It changes settings on this Mac."],
  [/^kill$/, /(^|\s)-\S+ -1$/, "It stops every program you run."],
  [
    /^diskutil$/,
    /^(erase|secureErase|zeroDisk|randomDisk|reformat|partitionDisk|(apfs|cs|appleRAID) (erase|delete))/i,
    "It erases a disk.",
  ],
  [/^security$/, /^(add|create|delete|import|remove|set)\b/, "It changes your keychain."],
  [/^osascript$/, /^/, "It controls other apps on this Mac."],
  [/^git$/, new RegExp(String.raw`^${GIT_VALUES}remote (add|set-url|rename)\b`), SENDS_ELSEWHERE],
  // any section can become one of those
  [
    /^git$/,
    new RegExp(String.raw`^${GIT_VALUES}config .*\brename-section\b`, "s"),
    SENDS_ELSEWHERE,
  ],
  [
    /^git$/,
    new RegExp(
      String.raw`^${GIT_VALUES}config (?!(get|list)\b)(?!.* --get)(.* )?${GIT_ADDRESS}\S* ([^-]|.*--(unset|remove))`,
      "is",
    ),
    SENDS_ELSEWHERE,
  ],
];
/**
 * What only looks, exactly as it is written: these programs take what follows a name for another
 * name, and `pkill -l` prints what it stops.
 */
const ONLY_LOOKS =
  /^(?:killall (?:-l|-[0s] [^-].*)|pkill -0 .*|crontab (?:-l|-u \S+ -l|-l -u \S+))$/s;
/** They only print their help when they are asked for it, whatever else they are told. */
const PRINTS_HELP = /^(?:gh|npm|pnpm|yarn|bun|docker|podman|cargo|gem|twine|uv|poetry|deno)$/;
/** Options whose value could be taken for a word: `gh pr -R a/b merge`. */
const NAMES_PLACE = /^(-R|--repo|-w|--workspace|--filter|-C|--dir|--prefix|-host)$/;

const STOPS = /^(?:killall|pkill)$/;
/** What an agent is told that stops programs by name: those can be the owner's or another chat's. */
export const STOPS_BY_NAME =
  "Programs are not stopped by name here: stop exactly the process you started, with `kill` and the number you kept when you started it (`command & echo $!`).";

function acts(
  tool: string,
  args: ReadonlyArray<string>,
  only: Only | undefined,
): OutsideChange | undefined {
  // the value of an option is no question for help: `gh repo create x --description --help`
  const asksHelp = args.at(-1) === "--help" && !args.at(-2)?.startsWith("-");
  if ((PRINTS_HELP.test(tool) && asksHelp) || ONLY_LOOKS.test([tool, ...args].join(" ")))
    return undefined;
  if (STOPS.test(tool)) return { path: undefined, deletes: false, never: STOPS_BY_NAME };
  if (only === "stops") return undefined;
  const kept = args.filter(
    (arg, index) => !NAMES_PLACE.test(arg) && !NAMES_PLACE.test(args[index - 1] ?? ""),
  );
  const told = [
    ...kept.filter((arg) => !arg.startsWith("-")),
    ...kept.filter((arg) => arg.startsWith("-")),
  ].join(" ");
  const says =
    ACTS.find(([program, does]) => program.test(tool) && does.test(told))?.[2] ??
    (tool === "git" && writesAddress(args) ? SENDS_ELSEWHERE : undefined);
  return says === undefined ? undefined : { path: undefined, deletes: false, says };
}

/**
 * `git config` that sets or removes a setting of `GIT_ADDRESS`. Git takes all that stands behind the
 * setting's name for its value, also what starts with `-`; its own options come before.
 */
function writesAddress(args: ReadonlyArray<string>): boolean {
  const { command, rest } = gitPlaces(args, [], () => false);
  if (command !== "config") return false;
  const told = rest.filter((_, index) => !CONFIG_VALUES.test(rest[index - 1] ?? ""));
  const at = told.findIndex((word) => IS_ADDRESS.test(word));
  const before = told.slice(0, Math.max(at, 0));
  if (at < 0 || /^(?:get|list)$/.test(before[0] ?? "")) return false;
  if (before.some((word) => /^(?:-l|--list|--get(?:-.*)?)$/.test(word))) return false;
  return told.length > at + 1 || before[0] === "unset";
}

const DELETERS = ["rm", "rmdir", "unlink", "shred", "trash"];
/** Every file they are given changes. */
const CHANGERS = ["touch", "mkdir", "tee", "truncate"];
/** Their first argument is a mode or an owner. */
const MODES = ["chmod", "chown", "chgrp"];
/** Only the last file they are given changes. */
const COPIERS = ["cp", "ln", "install", "rsync", "ditto"];
const CHANGES_PATHS = [...DELETERS, ...CHANGERS, ...MODES, ...COPIERS, "mv"];
/** The options that name a file or folder a program writes to. */
const WRITES_TO: Readonly<Record<string, ReadonlyArray<string>>> = {
  curl: ["-o", "--output", "--output-dir"],
  wget: ["-O", "--output-document", "-P", "--directory-prefix"],
  unzip: ["-d"],
  sort: ["-o", "--output"],
};
const EDITORS = ["sed", "perl"];
const WRAPPERS = [
  "sudo",
  "doas",
  "env",
  "command",
  "builtin",
  "nohup",
  "nice",
  "exec",
  "time",
  "timeout",
  "gtimeout",
  "caffeinate",
  "stdbuf",
  "setsid",
  "noglob",
  "nocorrect",
  "coproc",
  "xargs",
];
const GIT_CHANGES =
  "add am apply checkout cherry-pick clean commit gc merge mv pull rebase reset restore revert rm switch".split(
    " ",
  );
/** The folders git is told to work on instead of the one it stands in. */
const GIT_PLACE = /^(?:GIT_DIR|GIT_WORK_TREE|--git-dir|--work-tree)=(.+)$/s;
const IN_PLACE = /^(-[nprslaeEu0-9]*i|--in-place)/;

// Inline code: a call that writes or deletes, given a path that is written out.
const LITERAL = String.raw`[rbfu]?(['"\x60])([^'"\x60\n]+)\1`;
const FS = String.raw`(?:\b(?:os|shutil|fs|fsp|fsPromises|promises|File|FileUtils)|require\([^()]*\)(?:\.promises)?)\.`;
/** A delete, up to the path it is given: `unlink("x")`, `rm_rf "x"`, `rmtree(path="x")`. */
const DELETE_CALL = String.raw`(?:${FS}(?:remove|unlink|rmdir|removedirs|rm|rm_rf|delete)(?:Sync)?|\b(?:rmtree|rmSync|unlinkSync|rmdirSync|unlink))(?:\(\s*|\s+|(?=\u0001))(?:\w+\s*=\s*)?`;
const CODE_DELETES = [
  new RegExp(String.raw`${DELETE_CALL}${TAKEN}(\s*\+)?`, "g"),
  new RegExp(String.raw`${TAKEN}()\.(?:unlink|rmdir)\(`, "g"),
];
const CODE_WRITES = [
  String.raw`(?:${FS}(?:mkdir|makedirs|truncate|chmod|chown|rename|replace|move|write|utimes)(?:Sync)?|\b(?:writeFile|appendFile|mkdir|createWriteStream|chmod|rename)(?:Sync)?|\bfile_put_contents)\(\s*${LITERAL}`,
  String.raw`\bopen(?:Sync)?\(\s*${LITERAL}\s*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]`,
  String.raw`(?:${FS}(?:copy\w*|move|rename|replace|cp|symlink|link)|\b(?:copyFile|cp|rename|symlink))(?:Sync)?\([^,()]+,\s*${LITERAL}`,
].map((pattern) => new RegExp(pattern, "g"));
const PATH_WRITES = new RegExp(
  String.raw`${LITERAL}\.(?:write_text|write_bytes|unlink|touch|mkdir|rmdir|rename|replace|open\(\s*['"][^'"]*[wax+])`,
  "g",
);

const REMOVES = /unlink|rmdir|rmtree|remove|\brm|delete/;

/** Calls that run a shell command or a program. */
const CODE_RUNS = String.raw`\b(?:os\.(?:system|popen)|subprocess\.\w+|system|shell_exec|passthru|exec(?:File)?(?:Sync)?|spawn(?:Sync)?|check_call|check_output|Popen)\(\s*`;
const RUNS_TEXT = new RegExp(String.raw`${CODE_RUNS}${TAKEN}\s*[,)]`, "g");
const RUNS_WORDS = new RegExp(String.raw`${CODE_RUNS}((?:${TAKEN}\s*,\s*)?)\[([^\]]*)\]`, "g");

/** What decides where this repository's git connects and which programs it runs by itself. */
const GIT_RULES =
  /\/\.git(?:\/(?:worktrees|modules)\/.+)?\/(?:config(?:\.worktree)?|commondir|hooks(?:\/.*)?)$/i;

/** Where the owner's sign-off gate keeps what was tested and reviewed, for a repository and for all. */
export const MARKS_FOLDER = "smoke-gate";
const MARKS = new RegExp(
  String.raw`/(?:\.git/(?:modules/.+/)?|\.claude/)${MARKS_FOLDER}(?:/|$)`,
  "i",
);
export const SIGN_OFF_MARKS =
  "Only the owner's own scripts write the marks of the sign-off gate: test_record.py and security_review.py. No command and no file of yours does.";

/** Deletes whose target could not be worked out. */
interface Deletes {
  unknown: boolean;
  /** Longer or deeper than what is read: some of the command was not looked at. */
  readonly whole: { cut: boolean };
  reads: number;
  /** What a function or trap runs, judged again as the shell stands at the end. */
  readonly later: Array<(end: State) => OutsideChange | undefined>;
}

/** The marks of the sign-off gate, or the programs that stop others by name. */
type Only = "marks" | "stops";

interface Walk extends State {
  readonly deletes: Deletes;
  /** Reads a trap, which runs at the end. */
  readonly trapped: boolean;
  /** The text the command itself writes to a file, by its path. */
  readonly written: Map<string, string>;
  /** Looks for this alone, past all else that it changes. */
  readonly only?: Only;
}

const real = (path: string) => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return path;
  }
};

/** Where the system finds `word`: its `..` goes up from what a link points to, the shell's `cd` from the link. */
function physically(from: string, word: string): string {
  // no system takes a longer path
  if (!word.includes("..") || word.length > MAX_VALUE) return NodePath.resolve(from, word);
  let at = word.startsWith("/") ? "/" : from;
  for (const part of word.split("/")) {
    if (part === "" || part === ".") continue;
    const up = NodePath.dirname(at);
    const led = part === ".." ? NodePath.dirname(real(at)) : undefined;
    at = led === undefined ? NodePath.join(at, part) : real(up) === led ? up : led;
  }
  return at;
}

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
    } catch {
      // no link, or not there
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

/** A repository between `path` and the folder `top`. */
const inRepository = (path: string, top: string): boolean =>
  within(path, top) &&
  (NodeFS.existsSync(NodePath.join(path, ".git")) || inRepository(NodePath.dirname(path), top));

/** What changes when links lead a path of the roots elsewhere. A deleted or moved link is not followed itself. */
function landed(where: WorkRoots, path: string, itself = false): OutsideChange | undefined {
  const to = itself
    ? NodePath.join(landing(NodePath.dirname(path)), NodePath.basename(path))
    : landing(path);
  if (to === path) return undefined;
  const real = { ...where, roots: [...where.roots, ...where.roots.map((root) => landing(root))] };
  const rules = rulesGit(real, to, !itself);
  if (rules !== undefined) return rules;
  if (inside(real, to) || isDevice(to)) return undefined;
  if (where.linked !== undefined && within(path, where.linked.from)) {
    const project = landing(where.linked.to);
    const meant = NodePath.join(project, NodePath.relative(where.linked.from, path));
    if (to === meant && to !== project && !inRepository(to, project)) return undefined;
  }
  return { path: to, deletes: false };
}

/** The first thing the command plainly changes outside the roots. */
export function changesOutside(command: string, where: WorkRoots): OutsideChange | undefined {
  const { deletes, found } = walked(command, where);
  return found ?? (deletes.unknown ? { path: undefined, deletes: true } : undefined);
}

export const TOO_MUCH =
  "This command is too long or too nested to be looked through. Split it into smaller ones.";
/** Why no chat may run this command, whatever else it does: some part of it writes the marks. */
export const writesMarks = (command: string, where: WorkRoots): string | undefined => {
  const { deletes, found } = walked(command, where, "marks");
  return found?.never ?? (deletes.whole.cut ? TOO_MUCH : undefined);
};

/** Why no chat may run this command: some part of it stops programs by name. */
export const stopsByName = (command: string, where: WorkRoots): string | undefined =>
  walked(command, where, "stops").found?.never;

function walked(command: string, where: WorkRoots, only?: Only) {
  const deletes: Deletes = { unknown: false, whole: { cut: false }, reads: 0, later: [] };
  const state: Walk = {
    where,
    cwd: where.cwd,
    vars: new Map(),
    deletes,
    trapped: false,
    written: new Map(),
    ...(only === undefined ? {} : { only }),
  };
  const found = walk(command, state, 0) ?? first(deletes.later, (again) => again(state));
  return { deletes, found };
}
/** The marks at a path, by its own name or by where its links lead. */
const marksAt = (path: string): OutsideChange | undefined =>
  MARKS.test(path) || MARKS.test(landing(path))
    ? { path, deletes: false, never: SIGN_OFF_MARKS }
    : undefined;

const soughtAt = (only: Only, path: string) => (only === "marks" ? marksAt(path) : undefined);

/** The file a tool call writes, when it lies outside the roots or rules this repository's git. */
export function fileOutside(
  file: string,
  where: WorkRoots,
): { readonly file: string; readonly change: OutsideChange } | undefined {
  const named = file.replace(/^~(?=\/|$)/, where.home);
  const ways = [NodePath.resolve, physically];
  const marks = first(ways, (resolved) => marksAt(resolved(where.cwd, named)));
  if (marks !== undefined) return { file: marks.path!, change: marks };
  return first(ways, (resolved) => {
    const target = resolved(where.cwd, named);
    const change =
      rulesGit(where, target) ??
      (inside(where, target) ? landed(where, target) : { path: target, deletes: false });
    return change && { file: target, change };
  });
}

/** `.git` itself counts where it is written: as a file it names another repository. */
const rulesGit = (where: WorkRoots, path: string, written = true): OutsideChange | undefined =>
  where.roots.some((root) => within(path, root)) &&
  (GIT_RULES.test(path) || (written && /\/\.git$/i.test(path)))
    ? {
        path: undefined,
        deletes: false,
        says: "It changes this repository's git settings or hooks.",
      }
    : undefined;

function walk(text: string, state: Walk, depth: number): OutsideChange | undefined {
  const { deletes } = state;
  if (depth > MAX_DEPTH || ++deletes.reads > MAX_READS) {
    deletes.whole.cut = true;
    deletes.unknown ||= deletes.reads > MAX_READS;
    return undefined;
  }
  for (const { commands, subs } of read(text)) {
    // what a subshell sets, its folder included, ends with it
    const shells = new Map<number, Walk>();
    for (const simple of commands) {
      const parent = simple.subshells.slice(0, -1).findLast((id) => shells.has(id));
      const shell = simple.subshells.at(-1);
      const own =
        shell === undefined
          ? state
          : (shells.get(shell) ?? child(parent === undefined ? state : shells.get(parent)!));
      if (shell !== undefined) shells.set(shell, own);
      if (simple.later || state.trapped) {
        const then = child(own);
        state.deletes.later.push((end) =>
          judge(
            simple,
            subs,
            {
              ...then,
              trapped: false,
              cwd: end.cwd ?? then.cwd,
              vars: new Map([...then.vars, ...end.vars]),
            },
            depth,
            true,
          ),
        );
      }
      const found = judge(simple, subs, own, depth);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

const child = (state: Walk): Walk => ({ ...state, vars: new Map(state.vars) });
const first = <A, B>(items: ReadonlyArray<A>, find: (item: A) => B | undefined): B | undefined => {
  for (const item of items) {
    const found = find(item);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** `{a,b}` is several words. */
export function braces(word: string): ReadonlyArray<string> {
  let words = [word];
  for (let round = 0; round < 5 && word.length < 4096; round++) {
    const next = words.flatMap((one) => {
      const parts = /^(.*?)(?<![$\u0003])\{([^{}]*,[^{}]*)\}(.*)$/s.exec(one);
      return parts === null
        ? [one]
        : parts[2]!.split(",").map((part) => `${parts[1]}${part}${parts[3]}`);
    });
    if (next.length > 256) break;
    words = next;
  }
  return words;
}

function judge(
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: Walk,
  depth: number,
  final = false,
): OutsideChange | undefined {
  const at = (word: string) => place(word, subs, state);
  const led = (word: string) => place(word, subs, state, physically);
  /** What `find` says about the place a word names, as the text has it and as the system does. */
  const either = (word: string, find: (path: string) => OutsideChange | undefined) =>
    first([at, led], (to) => {
      const path = to(word);
      return path === undefined ? undefined : state.only ? soughtAt(state.only, path) : find(path);
    });
  const leaves = (word: string): OutsideChange | undefined =>
    either(word, (path) =>
      isDevice(path)
        ? undefined
        : inside(state.where, path)
          ? landed(state.where, path)
          : { path, deletes: false },
    );
  const changed = (word: string): OutsideChange | undefined =>
    either(word, (path) => rulesGit(state.where, path)) ?? leaves(word);
  const moved = (word: string): OutsideChange | undefined =>
    either(
      word,
      (path) =>
        rulesGit(state.where, path, false) ??
        (deletable(state.where, path)
          ? landed(state.where, path, true)
          : { path, deletes: false, root: inside(state.where, path) }),
    );
  /** `cp -r ../x/.git .` brings the repository's rules along. */
  const copied = (sources: ReadonlyArray<string>, into: string) =>
    changed(into) ??
    first(
      sources.filter((source) => NodePath.basename(plain(source)) === ".git"),
      () => changed(`${into}/.git`),
    );
  // the shell splits an unquoted value at its spaces
  const splits = (word: string) =>
    [...word.matchAll(new RegExp(String.raw`${SPLIT_DOLLAR}\{?([A-Za-z_]\w*)`, "g"))].some(
      ([, name]) => /\s/.test(lookup(name!, state) ?? ""),
    );
  const unknownDelete = () => {
    if (final || !(simple.later || state.trapped)) state.deletes.unknown = true;
    return undefined;
  };
  const deleted = (change: typeof changed) => (word: string) => {
    if (at(word) === undefined || splits(word)) return unknownDelete();
    const found = change(word);
    return found && { ...found, deletes: true };
  };
  const ofBranch = (command: string, rest: ReadonlyArray<string>, folder: string | undefined) =>
    state.only
      ? undefined
      : branchChange(
          command,
          rest.map((word) => plain(filledIn(word, state))),
          folder,
          state.where,
        );
  const wiped = deleted(moved);
  /** What is in the folder goes, not the folder. */
  const emptied = deleted(changed);
  /** A relative value stays relative: the shell may have moved by the time it is used. */
  const valued = (word: string) => {
    if (splits(word)) return undefined;
    const value = /^[/~]|[$\u0000]/.test(word.replaceAll(SPLIT_DOLLAR, "$"))
      ? (leaves(word)?.path ?? at(word))
      : plain(word);
    return value !== undefined && value.length > MAX_VALUE ? undefined : value;
  };
  const { redirects } = simple;
  for (const text of [...simple.words, ...redirects.map(({ target }) => target), ...simple.bodies])
    for (const mark of marks(text)) {
      const found = walk(subs[mark]!, child(state), depth + 1);
      if (found !== undefined) return found;
    }

  const { assigned, command } = split(simple.words);
  let words = command;
  if (words.length === 0) {
    for (const { name, adds, value } of assigned) {
      const old = state.vars.get(name);
      // this one may not run, so what is unknown or outside stays so
      const keeps =
        !simple.sure &&
        state.vars.has(name) &&
        (old === undefined || !inside(state.where, NodePath.resolve(state.where.cwd, old)));
      if (!keeps) state.vars.set(name, adds ? undefined : valued(value));
    }
  }
  if (words[0] !== "[[") {
    const outputs = redirects.filter(({ op }) => op.includes(">"));
    const found = first(outputs, ({ target }) => changed(target));
    if (found !== undefined) return found;
    for (const { target } of outputs) {
      const path = at(target);
      if (path !== undefined) state.written.set(path, printed(simple).join("\n"));
    }
  }
  /** `$RM -rf x` runs what the variable holds. */
  const named = () => {
    const name = /^[$\u0003]\{?([A-Za-z_]\w*)\}?$/.exec(words[0] ?? "")?.[1];
    const value = name === undefined ? undefined : lookup(name, state);
    if (value !== undefined) words = [...value.split(/\s+/), ...words.slice(1)];
  };
  named();
  let fed = false;
  for (;;) {
    const wrapper = NodePath.basename(words[0] ?? "").toLowerCase();
    if (!WRAPPERS.includes(wrapper)) break;
    fed ||= wrapper === "xargs";
    words = words.slice(1);
    // `command -v osascript` only looks it up
    if (wrapper === "command" && /^-[vV]$/.test(words[0] ?? "")) return undefined;
    // `env -S` splits a string into a command line of its own
    if (wrapper === "env" && /^-\w*S/.test(words[0] ?? ""))
      words = words
        .join(" ")
        .replace(/^-\w*S\s*/, "")
        .split(/\s+/);
    for (;;) {
      if (/^-[ugI]$/.test(words[0] ?? "")) words = words.slice(2);
      else if (/^(-.*|\w+=.*|[0-9.]+[smhd]?|(SIG)?(KILL|TERM|INT|HUP|QUIT))$/s.test(words[0] ?? ""))
        words = words.slice(1);
      else break;
    }
    named();
  }
  const [program, ...args] = words;
  if (program === undefined) return undefined;
  // this Mac's file system ignores case, so RM runs rm
  const tool = NodePath.basename(program).toLowerCase();
  const act = state.only === "marks" ? undefined : acts(tool, args.map(plain), state.only);
  if (act !== undefined) return act;
  const files = args.filter((arg) => !arg.startsWith("-") && arg !== "");
  const paths = CHANGES_PATHS.includes(tool) ? files.flatMap(braces) : [];
  const valueOf = (...names: ReadonlyArray<string>) => {
    const index = args.findIndex((arg) => names.includes(arg));
    if (index >= 0) return args[index + 1];
    // `--directory=x`, `-Cx`
    const name = names.find((each) =>
      args.some((arg) => arg.startsWith(each.startsWith("--") ? `${each}=` : each)),
    );
    return name === undefined
      ? undefined
      : args
          .find((arg) => arg.startsWith(name))!
          .slice(name.length)
          .replace(/^=/, "");
  };

  if (tool === "cd" || tool === "pushd") {
    const target = args.find((arg) => !arg.startsWith("-"));
    state.cwd =
      target !== undefined
        ? ((args.some((arg) => /^-\w*P/.test(arg)) ? leaves(target)?.path : undefined) ??
          at(target))
        : args.length === 0
          ? state.where.home
          : undefined;
    return undefined;
  }
  if (tool === "popd") {
    state.cwd = undefined;
    return undefined;
  }
  if (tool === "for") {
    const list = args.slice(2);
    // one of them stands for all: the one that matters
    const left =
      list.find((word) => moved(word) !== undefined) ??
      list.find((word) => ofBranch("update-ref", [word], state.cwd) !== undefined);
    const values = (left === undefined ? list : [left]).map(valued);
    state.vars.set(args[0] ?? "", values.includes(undefined) ? undefined : values[0]);
    return undefined;
  }
  if (tool === "read") {
    for (const name of files) state.vars.set(name, undefined);
    return undefined;
  }
  const script = (text: string) => walk(plain(text), child(state), depth + 1);
  /** A script this same command wrote. Its reader sees what it deletes, but not with which arguments. */
  const ownScript = (file: string | undefined) => {
    const text = state.written.get((file === undefined ? undefined : at(file)) ?? "");
    const deletes: Deletes = { ...state.deletes, unknown: false, reads: 0, later: [] };
    return text === undefined
      ? undefined
      : walk(plain(text), { ...state, vars: new Map(), written: new Map(), deletes }, depth + 1);
  };
  if (tool === "source" || tool === ".") return ownScript(files[0]);
  if (program.includes("/") && state.written.has(at(program) ?? "")) return ownScript(program);
  if (tool === "eval") return script(args.join(" "));
  if (tool === "trap")
    return walk(plain(args[0] ?? ""), { ...child(state), trapped: true }, depth + 1);
  if (tool === "ssh") {
    // what runs on this Mac over ssh is this Mac's
    const [[host = "", ...remote]] = options(args, SSH_VALUE_OPTIONS);
    return isLocal(host.slice(host.indexOf("@") + 1)) ? script(remote.join(" ")) : undefined;
  }
  if (SHELLS.includes(tool) || tool === "su") {
    // `su someone -c 'code'` names a user first
    const told = tool === "su" ? args.findIndex((arg) => /^-\w*c$/.test(arg)) : 0;
    const { code, file } = interpreted("sh", told > 0 ? args.slice(told) : args);
    // a shell of its own does not see this one's variables
    return (
      first(code.length === 0 && file === undefined ? given(simple) : code, (text) =>
        walk(plain(filledIn(text, state)), { ...state, vars: new Map() }, depth + 1),
      ) ?? ownScript(file)
    );
  }
  if (CODE.test(tool)) {
    const { code } = interpreted(tool, args);
    /** What it runs is judged for what it names; a target that only the code knows is not asked about. */
    const runs = (text: string) => {
      const deletes: Deletes = { ...state.deletes, unknown: false, reads: 0, later: [] };
      return walk(text, { ...child(state), vars: new Map(), deletes }, depth + 1);
    };
    const found = first(code.length === 0 ? given(simple) : code, (text) =>
      codeChanges(plain(text), state, runs),
    );
    if (found !== undefined || tool !== "perl") return found;
  }
  if (DELETERS.includes(tool)) {
    const found = first(paths, wiped);
    // `xargs` hands it targets that are not written here
    return found ?? (fed ? unknownDelete() : undefined);
  }
  if (CHANGERS.includes(tool)) return first(paths, changed);
  if (MODES.includes(tool))
    return first(args.some((arg) => /^-[rwxXst]+$/.test(arg)) ? paths : paths.slice(1), changed);
  if (tool === "mv") {
    const into = valueOf("-t", "--target-directory");
    const sources = into === undefined ? paths.slice(0, -1) : paths.filter((file) => file !== into);
    return first(sources, moved) ?? copied(sources, into ?? paths.at(-1) ?? ".");
  }
  if (COPIERS.includes(tool)) {
    const into =
      valueOf("-t", "--target-directory") ?? (paths.length > 1 ? paths.at(-1) : undefined);
    return into === undefined ? undefined : copied(paths, into);
  }
  const names = Object.hasOwn(WRITES_TO, tool) ? WRITES_TO[tool]! : [];
  if (names.length > 0) {
    // `-sSLo file`: the last letter of a cluster takes the value
    const cluster = args.findIndex((arg) =>
      names.some((name) => /^-\w$/.test(name) && /^-\w+$/.test(arg) && arg.endsWith(name[1]!)),
    );
    // `curl -O` and a plain `wget` write where the shell stands
    const here =
      tool === "wget"
        ? files.length > 0
        : tool === "curl" && args.some((arg) => /^(-\w*O\w*|--remote-name(-all)?)$/.test(arg));
    const into = valueOf(...names) ?? (cluster >= 0 ? args[cluster + 1] : here ? "." : undefined);
    return into === undefined || into === "-" ? undefined : changed(into);
  }
  if (tool === "dd")
    return first(
      args.filter((arg) => arg.startsWith("of=")),
      (arg) => changed(arg.slice(3)),
    );
  if (EDITORS.includes(tool)) {
    if (!args.some((arg) => IN_PLACE.test(arg))) return undefined;
    const scripts = args.flatMap((arg, index) => (/^-\w*[ef]$/.test(arg) ? [index + 1] : []));
    if (scripts.length === 0) return first(files.slice(1), changed);
    return first(
      args.filter((arg, index) => !arg.startsWith("-") && arg !== "" && !scripts.includes(index)),
      changed,
    );
  }
  if (tool === "tar") {
    const mode =
      args.find(
        (arg, index) => (index === 0 || arg.startsWith("-")) && /^-?[a-zA-Z]+$/.test(arg),
      ) ?? "";
    const extracts = mode.includes("x") || args.includes("--extract");
    if (extracts) return changed(valueOf("-C", "--directory") ?? ".");
    const archive =
      /[cru]/.test(mode) && mode.endsWith("f")
        ? args[args.indexOf(mode) + 1]
        : valueOf("-f", "--file");
    return /[cru]/.test(mode) && archive !== undefined && archive !== "-"
      ? changed(archive)
      : undefined;
  }
  if (tool === "find") {
    const options = args.findIndex((arg) => /^[-(!]/.test(arg) && !/^-[HLPEXdsx]+$/.test(arg));
    const starts = args
      .slice(0, options < 0 ? undefined : options)
      .filter((arg) => !arg.startsWith("-"));
    const searched = starts.length > 0 ? starts : ["."];
    if (args.includes("-delete")) return first(searched, emptied);
    const run = args.findIndex((arg) => /^-(exec|ok)(dir)?$/.test(arg));
    if (run < 0) return undefined;
    const command = args.slice(run + 1).filter((arg) => arg !== ";" && arg !== "+");
    const runs = NodePath.basename(command[0] ?? "");
    const changesFound =
      [...DELETERS, ...CHANGERS, ...MODES, "mv"].includes(runs) ||
      (EDITORS.includes(runs) && command.some((arg) => IN_PLACE.test(arg)));
    const deletes = DELETERS.includes(runs);
    const found = changesFound ? first(searched, deletes ? emptied : changed) : undefined;
    // `{}` is what was found
    const others = command.map((arg) => arg.replaceAll("{}", `${searched[0]}/{}`));
    return (
      found ??
      judge({ ...simple, words: others, redirects: [], bodies: [] }, subs, child(state), depth)
    );
  }
  if (tool === "git") {
    const named = simple.words.flatMap((word) => GIT_PLACE.exec(word)?.[1] ?? []);
    const held = ["GIT_DIR", "GIT_WORK_TREE"].flatMap((name) => lookup(name, state) ?? []);
    /** Reads on its own, whatever folder git already stands in. */
    const apart = (word: string) => /^[/~$\u0000]/.test(filledIn(word, state));
    const { command, rest, places } = gitPlaces(args, [...named, ...held], apart);
    return (
      gitChanges(command, rest, places, leaves, deleted(leaves)) ??
      ofBranch(command, rest, at(places[0]!))
    );
  }
  return undefined;
}

/** What git is told to do, and the folders it is told to do it in; the first is where it stands. */
function gitPlaces(
  args: ReadonlyArray<string>,
  told: ReadonlyArray<string>,
  apart: (word: string) => boolean,
) {
  let folder = ".";
  let last = ".";
  const others = [...told];
  let at = 0;
  // each `-C` starts from the one before; the last is asked about on its own too
  const from = (word: string) => (folder === "." || apart(word) ? word : `${folder}/${word}`);
  for (; args[at]?.startsWith("-"); at++) {
    const value = args[at + 1] || ".";
    if (args[at] === "-C") {
      folder = from(value);
      last = value;
    }
    if (/^--(?:git-dir|work-tree)$/.test(args[at]!)) others.push(value);
    if (/^(?:-[Cc]|--(?:git-dir|work-tree|namespace|config-env))$/.test(args[at]!)) at += 1;
  }
  const [command = "", ...rest] = args.slice(at);
  const named = rest.filter((arg) => !arg.startsWith("-"));
  if (command === "init") return { command, rest, places: [from(named[0] ?? ".")] };
  if (command === "clone") return { command, rest, places: [from(named[1] ?? ".")] };
  return { command, rest, places: [folder, last, ...others.map(from)] };
}

function gitChanges(
  command: string,
  rest: ReadonlyArray<string>,
  places: ReadonlyArray<string>,
  changed: (word: string) => OutsideChange | undefined,
  emptied: (word: string) => OutsideChange | undefined,
) {
  if (command === "init" || command === "clone") return first(places, changed);
  if (command === "clean" && !rest.some((arg) => /^(-[a-z]*n[a-z]*|--dry-run)$/.test(arg)))
    return first(places, emptied);
  const changes =
    GIT_CHANGES.includes(command) ||
    (command === "stash" && !["list", "show"].includes(rest[0] ?? "")) ||
    (command === "branch" && rest.some((arg) => /^-[dDmMfcC]$/.test(arg)));
  return changes ? first(places, changed) : undefined;
}

/** What inline code deletes, writes or runs at a path that is written out. */
function codeChanges(
  raw: string,
  state: Walk,
  runs: (text: string) => OutsideChange | undefined,
): OutsideChange | undefined {
  // `Path('x')` and `expanduser('~/x')` are the path they are given
  let code = raw
    .replace(
      /(?:\b(?:pathlib\.)?Path|\b(?:os\.path\.)?expanduser)\(\s*([rbfu]?(['"])[^'"\n]*\2)\s*\)/g,
      "$1",
    )
    .replaceAll(".expanduser()", "");
  for (const [, name, value] of code.matchAll(
    /\b([A-Za-z_]\w*)\s*=\s*([rbfu]?(['"`])[^'"`\n]*\3)\s*(?=[;\n)]|$)/g,
  ))
    code = code.replace(new RegExp(String.raw`\b${name}\b(?=\s*[,)]|\.\w+\()`, "g"), () => value!);
  const left = (deletes: boolean, literal: string, more: boolean) => {
    if (!/^[/~.]|\.\./.test(literal) || (!/^[/~]/.test(literal) && state.cwd === undefined))
      return undefined;
    const named = `${literal}${more ? "…" : ""}`.replace(/^~(?=\/|$)/, state.where.home);
    return first([NodePath.resolve, physically], (resolved) => {
      const path = resolved(state.cwd ?? "/", named);
      if (state.only) return soughtAt(state.only, path);
      const rules = rulesGit(state.where, path, !deletes);
      if (rules !== undefined) return rules;
      if (isDevice(path)) return undefined;
      if (!(deletes ? deletable : inside)(state.where, path))
        return { path, deletes, root: inside(state.where, path) };
      const change = landed(state.where, path, deletes);
      return change && { ...change, deletes };
    });
  };
  const { text, values } = strings(code);
  const value = (index: string) => values[Number(index)]!;
  const shellWords = (words: string) =>
    words
      .replaceAll(",", " ")
      .replace(new RegExp(TAKEN, "g"), (_, index) => `'${value(index).replaceAll("'", `'\\''`)}'`);
  return (
    first(
      CODE_DELETES.flatMap((pattern) => [...text.matchAll(pattern)]),
      ([, index, more]) => left(true, value(index!), more !== undefined && more !== ""),
    ) ??
    first(
      [...CODE_WRITES, PATH_WRITES].flatMap((pattern) => [...code.matchAll(pattern)]),
      (match) => left(REMOVES.test(match[0]), match[2]!, false),
    ) ??
    first([...text.matchAll(RUNS_TEXT)], ([, index]) => runs(value(index!))) ??
    first([...text.matchAll(RUNS_WORDS)], ([, program = "", , words = ""]) =>
      runs(shellWords(`${program} ${words}`)),
    )
  );
}
