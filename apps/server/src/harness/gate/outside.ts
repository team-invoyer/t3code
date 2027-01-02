// oxlint-disable effecttsgo/node-builtin-import -- path arithmetic on a command's text; it asks the disk only where links lead.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { branchChange, takesFromHost } from "./branches.ts";
import { codeDeletesData, type DatabaseLoss, deletesData, isDatabaseShell } from "./databases.ts";
import {
  textFed,
  type Files,
  fileText,
  isFed,
  noFiles,
  notes,
  ran,
  sendsOwnFields,
} from "./fed.ts";
import {
  codeReadsSecret,
  COPIES,
  findsSecret,
  HANDS_OUT,
  isSignInStore,
  copiesHere,
  namesFiles,
  printsSecret,
  readsSecretFile,
} from "./handsOut.ts";
import { CODE, strings, TAKEN } from "./inlineCode.ts";
import { canGo, holdsOthersChanges, isNewSince, isOwnBackup, landing, taken } from "./keeps.ts";
import { readsSql } from "./looking.ts";
import { IS_JSON, isLocal, options, SSH_VALUE_OPTIONS, webParts } from "./matcher.ts";
import {
  braces,
  deletable,
  filledIn,
  functionsIn,
  given,
  inside,
  interpreted,
  isCut,
  isDevice,
  lookup,
  marks,
  MAX_DEPTH,
  MAX_READS,
  MAX_TEXT,
  MAX_VALUE,
  optionsOf,
  place,
  plain,
  printed,
  read,
  SHELLS,
  split,
  SPLIT_DOLLAR,
  within,
  withoutValues,
  type Simple,
  type State,
  type WorkRoots,
} from "./shellText.ts";

// What a command does that can't be undone or reaches other people: the owner is asked about it.
// Outside its own folders that is a delete, a file git can't bring back, and one that programs obey.
// A target that cannot be worked out counts only where the shell itself deletes, and a program that
// is not listed here (a package manager with its caches) is not judged.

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

const WRITES_TO_PEOPLE = "It writes to other people on GitHub.";
const SENDS_MAIL = "It sends an email.";
/** Inline code that hands an email to a mail server, unless that is this Mac's own catcher. */
const MAILS = /\bsmtplib\.SMTP|\bcreateTransport\(|\bNet::SMTP\b|\bnew PHPMailer\b/;
const PHP_MAILS = /(?<![\w>:$])mail\(\s*['"$]|\bMail::(?:to|send|raw|queue)\(|->notify\(/;
const CATCHER_HOST = String.raw`['"](?:127\.0\.0\.1|localhost)['"]`;
const CATCHER_PORT = String.raw`['"]?(?:1025|1026|2525)\b`;
/** A mail server that inline code connects to, with what it is told of it. */
const MAIL_SERVERS =
  /\b(?:smtplib\.SMTP\w*|createTransport|Net::SMTP\.(?:start|new))\(((?:[^()]|\([^()]*\))*)\)/g;
const IS_CATCHER = new RegExp(
  String.raw`^\s*(?:\{\s*)?(?:host\s*[:=]\s*)?${CATCHER_HOST}\s*,\s*(?:port\s*[:=]\s*)?${CATCHER_PORT}(?![\s\S]*\b(?:host|service|url)\b)`,
);
/** Whether inline code hands mail to anything but this Mac's own catcher. */
function mailsOut(code: string, isPhp: boolean): boolean {
  if (isPhp && PHP_MAILS.test(code)) return true;
  if (!MAILS.test(code)) return false;
  // another server can be named later
  if (/\.connect\(/.test(code)) return true;
  const servers = [...code.matchAll(MAIL_SERVERS)];
  return servers.length === 0 || !servers.every(([, told]) => IS_CATCHER.test(told!));
}
const DELETES_CONTAINERS = "It deletes containers' data on this Mac.";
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
  [/^gh$/, /^gist (create|new|edit)\b/, "It publishes files as a gist on GitHub."],
  [/^gh$/, /^repo (create|new)\b/, "It creates a repository on GitHub."],
  [
    /^gh$/,
    /^repo (edit|rename|archive|unarchive)\b/,
    "It changes a repository's settings on GitHub.",
  ],
  // either can stand for any other command, or a program
  [
    /^gh$/,
    /^(alias (set|import|delete)|(extensions?|ext) (install|upgrade|exec|create))\b/,
    "It changes what `gh` runs on this Mac.",
  ],
  [/^gh$/, /^workflow (run|enable|disable)\b/, "It runs or changes a workflow on GitHub."],
  [/^gh$/, /^release (create|new|edit|upload)\b/, "It publishes or changes a release on GitHub."],
  [/^gh$/, /^(secret|variable) (set|remove)\b/, "It changes secrets or variables on GitHub."],
  [
    /^gh$/,
    /^api\b.*(\s|--method=|-i?X=?)(POST|PUT|PATCH|DELETE)\b/is,
    "It changes something on GitHub.",
  ],
  // fields make it a POST, unless it says GET; a GraphQL query is one that only reads
  [
    /^gh$/,
    /^api (?!graphql\b)(?!.*\bGET\b).*\s(-i?[fF]|--(raw-)?field\b|--input\b)/s,
    "It changes something on GitHub.",
  ],
  [/^gh$/, /^api graphql\b.*\bmutation\b/s, "It changes something on GitHub."],
  // `--dry-run` only tries, unless it is told `false`
  [
    /^(npm|pnpm|yarn|bun|cargo|uv|poetry|deno)$/,
    /^(\+\S+ )?((npm|recursive|multi|m) )?(un)?pub(l(i(sh?)?)?)?\b(?!(?!.*\bfalse\b).*\s--dry-run(\s|$))/s,
    "It publishes or withdraws a package.",
  ],
  [/^(gem|cargo)$/, /^(\+\S+ )?(push|yank)\b/, "It publishes or withdraws a package."],
  [
    /^(twine|python[0-9.]*|uvx|pipx)$/,
    /^(run )?(twine )?upload( |$)/,
    "It publishes or withdraws a package.",
  ],
  [
    /^(docker|podman)$/,
    /^((image |manifest |compose (?!.*\b(exec|run)\b)(\S+ )*)?push\b|((buildx|builder|image) )?(build|bake|b)\b.*\s--push\b)/s,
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
    /^(quiet )?(erase|secureErase|zeroDisk|randomDisk|reformat|partitionDisk|(apfs|ap|cs|coreStorage|appleRAID|ar) (erase|delete))/i,
    "It erases a disk.",
  ],
  [/^security$/, /^(add|create|delete|import|remove|set)\b/, "It changes your keychain."],
  [/^osascript$/, /^/, "It controls other apps on this Mac."],
  [
    /^gh$/,
    /^(issue|discussion) (create|new|comment|edit|close|reopen|transfer)\b/,
    WRITES_TO_PEOPLE,
  ],
  [/^(mail|mailx|s-nail|mutt|neomutt|himalaya)$/, /^(?!-[eHf]\b)./s, SENDS_MAIL],
  [/^(sendmail|msmtp|ssmtp|postdrop|mailsend|sendemail)$/, /^(?!-(bp|q)$)/, SENDS_MAIL],
  [/^swaks$/, /^/, SENDS_MAIL],
  [/^(imessage|imsg|signal-cli)$/, /\bsend\b/, "It sends a message."],
  [
    /^twilio$/,
    /\b(messages|calls|verifications)\b(?:(?!\b(?:messages|calls|verifications)\b).)*\bcreate\b|:create\b/,
    "It sends a message.",
  ],
  [
    /^stripe$/,
    /\b(create|update|delete|cancel|capture|confirm|pay|refund|reverse|finalize|send|void|post)\b/,
    "It changes something at Stripe, where money moves.",
  ],
  [
    /^(docker|podman|nerdctl)$/,
    /^(volume (rm|remove|prune)|(system|container) (prune|reset)|machine (rm|reset))\b/,
    DELETES_CONTAINERS,
  ],
  [
    /^(docker|podman|docker-compose|podman-compose|nerdctl)$/,
    /^(?:(?:(?! down\b).)* )?down\b.*\s(-\w*v|--volumes)\b/s,
    DELETES_CONTAINERS,
  ],
  [
    /^(docker|podman|docker-compose|podman-compose|nerdctl)$/,
    /^((container|compose) )?(rm|remove)\b.*\s(-\w*v|--volumes)\b/s,
    DELETES_CONTAINERS,
  ],
  [
    /^git$/,
    new RegExp(String.raw`^${GIT_VALUES}stash (clear|drop)\b`),
    "It deletes work that git put aside.",
  ],
  [
    /^tmutil$/,
    /^(delete|disable|removedestination|deletelocalsnapshots)/,
    "It deletes backups of this Mac.",
  ],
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

const WRITES_PULL = /^(?:create|new|comment|review|edit|close|ready|reopen)$/;
/**
 * Whether `gh pr comment` and the like write to a repository that is not the chat's own. Each one that
 * is named counts, whichever `gh` takes; without a name it is the folder's.
 */
function writesElsewhere(
  args: ReadonlyArray<string>,
  around: ReadonlyArray<string>,
  where: WorkRoots,
): boolean {
  const named = args.flatMap((arg, at) => {
    const option = /^(?:-[dfwec]*R=?|--repo=)(.+)$/s.exec(arg)?.[1];
    if (option !== undefined) return [option];
    if (/^(?:-[dfwec]*R|--repo)$/.test(arg)) return [args[at + 1] ?? ""];
    // a text that only mentions an address is no place to write to
    const isText = /^(?:-[bBtFTH]|--(?:body|title|body-file|template|base|head))$/.test(
      args[at - 1] ?? "",
    );
    const link = /^https?:\/\/([\w.-]+\/[\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(arg)?.[1];
    return link === undefined || isText ? [] : [link];
  });
  const rest = args.filter(
    (arg, at) => !/^(?:-R|--repo)/.test(arg) && !/^(?:-R|--repo)$/.test(args[at - 1] ?? ""),
  );
  // behind an option that stands first, any word can be the command
  const words = rest.filter((arg) => !arg.startsWith("-"));
  const isPlaced = rest.length > 1 && rest.slice(0, 2).every((arg) => !arg.startsWith("-"));
  const writes = isPlaced
    ? words[0] === "pr" && WRITES_PULL.test(words[1]!)
    : words.includes("pr") && words.some((word) => WRITES_PULL.test(word));
  return (
    writes &&
    [...named, ...around].some((one) => {
      const name = one.replace(/^https:\/\//, "").toLowerCase();
      return !where.repositories?.has(name.split("/").length === 2 ? `github.com/${name}` : name);
    })
  );
}

/** Options of `swaks` that say who and what, and not through which server. */
const SWAKS_SAYS =
  /^--?(?:t|to|f|from|helo|ehlo|h-\w+|header|body|add-header|attach|attach-\w+|hide-all|n|suppress-data)$/;
/** Every server it is told is this Mac's mail catcher, and one is told. */
function swaksLocally(args: ReadonlyArray<string>): boolean {
  let servers = 0;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (/^--?(?:s|server)$/.test(arg)) {
      if (!/^(?:127\.0\.0\.1|localhost):(?:1025|1026|2525)$/.test(args[++at] ?? "")) return false;
      servers += 1;
    } else if (arg.startsWith("-") && !SWAKS_SAYS.test(arg)) return false;
  }
  return servers > 0;
}

/** What a program is told, its words first: as they stand, and without the values its options may have. */
function toldTo(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const kept = args.filter(
    (arg, index) => !NAMES_PLACE.test(arg) && !NAMES_PLACE.test(args[index - 1] ?? ""),
  );
  const options = kept.filter((arg) => arg.startsWith("-"));
  const words = kept.filter((arg) => !arg.startsWith("-"));
  // `gh api -X GET`: there the value says what it does
  const ways = kept[0] === "api" ? [words] : [words, withoutValues(kept)];
  return ways.map((way) => [...way, ...options].join(" "));
}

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
  if (tool === "swaks" && swaksLocally(args)) return undefined;
  if (STOPS.test(tool)) return { path: undefined, deletes: false, never: STOPS_BY_NAME };
  if (only === "stops") return undefined;
  const ways = toldTo(args);
  const says =
    ACTS.find(
      ([program, does]) => program.test(tool) && ways.some((told) => does.test(told)),
    )?.[2] ?? (tool === "git" && writesAddress(args) ? SENDS_ELSEWHERE : undefined);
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

/** What `gh` is told when it deletes a branch on the host. */
const TAKES_BRANCH =
  /^api\b(?=.*(?:\b|X)DELETE\b).*\bgit\/refs?\b|^pr close\b.*\s(?:-(?=\w*d)[dcR]+|--delete-branch)\b/s;
const FORCED =
  "Force pushes and deleting a branch on the host are the owner's own to do. Push new commits instead.";
const losing = ({ name, by, isUnseen }: DatabaseLoss): OutsideChange => {
  const says = isUnseen
    ? "It can't be seen what this SQL does"
    : name === undefined || /[$\u0000]/.test(name)
      ? "It deletes data in a database, and the app can't tell that it is a test one"
      : `It deletes data in the database ${name}, which doesn't look like a test one`;
  return { path: undefined, deletes: false, says: `${says}${by === undefined ? "." : `: ${by}`}` };
};

const DELETERS = ["rm", "rmdir", "unlink", "shred", "trash"];
/** Every file they are given changes. */
const CHANGERS = ["touch", "mkdir", "tee", "truncate"];
/** Their first argument is a mode or an owner. */
const MODES = ["chmod", "chown", "chgrp"];
/** Only the last file they are given changes. */
const COPIERS = ["cp", "ln", "install", "rsync", "ditto", "scp"];
const CHANGES_PATHS = [...DELETERS, ...CHANGERS, ...MODES, ...COPIERS, "mv"];
/** The options that name a file or folder a program writes to. */
const WRITES_TO: Readonly<
  Record<string, { readonly names: ReadonlyArray<string>; readonly letters: string }>
> = {
  curl: {
    names:
      "-o -D -c --output --output-dir --dump-header --cookie-jar --trace --trace-ascii --stderr --etag-save --hsts --alt-svc --libcurl".split(
        " ",
      ),
    letters: "AbcCdDeEFhHKmoPQrtTuUwxXyYz",
  },
  wget: {
    names:
      "-O -P -o -a --output-document --directory-prefix --output-file --append-output --save-cookies".split(
        " ",
      ),
    letters: "aABDeiIloOPQRtTUwX",
  },
  unzip: { names: ["-d"], letters: "dP" },
  sort: { names: ["-o", "--output"], letters: "kotST" },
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
/** The letters of a wrapper's options that take a value. */
const WRAPPER_VALUES: Readonly<Record<string, string>> = {
  xargs: "aEILnPsdJRS",
  sudo: "ugpCDRThrtU",
  doas: "uC",
  env: "uCP",
  nice: "n",
  timeout: "ks",
  gtimeout: "ks",
  caffeinate: "tw",
  stdbuf: "ioe",
  exec: "a",
  time: "fo",
};
/** Whether a wrapper's option has its value in the next word: `-u`, `-nu`, `--user`. */
function hasValueBehind(wrapper: string, arg: string): boolean {
  const letters = Array.from(WRAPPER_VALUES[wrapper] ?? "");
  const at = /^-[^-]/.test(arg)
    ? Array.from(arg).findIndex((letter, index) => index > 0 && letters.includes(letter))
    : -1;
  return (
    (at > 0 && at === arg.length - 1) ||
    /^--(?:user|group|host|prompt|chdir|arg-file|delimiter|max-args|max-lines|max-procs|signal|kill-after|unset|adjustment)$/.test(
      arg,
    )
  );
}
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
  readonly whole: { cut: boolean; text: number };
  reads: number;
  /** What a function or trap runs, judged again as the shell stands at the end. */
  readonly later: Array<(end: State) => OutsideChange | undefined>;
}

/** The marks of the sign-off gate, the programs that stop others by name, or what else nobody may do. */
type Only = "marks" | "stops" | "refused";

const RESOLVERS_OWN =
  "Resolver's own files, and the hooks and settings that check your work, are not yours to change. Put files into your own folder, and tell the owner what should change in the app.";
/** What decides how every chat is checked: the app's folder but for the worktrees, the owner's hooks and settings. */
function isResolvers(where: WorkRoots, path: string, above: boolean): boolean {
  const lower = path.toLowerCase();
  const home = where.home.toLowerCase();
  const [app, claude] = [`${home}/.harness`, `${home}/.claude`];
  if (above && (lower === app || lower === claude)) return true;
  if (within(lower, app)) return lower !== app && !within(lower, `${app}/worktrees`);
  return (
    within(lower, `${claude}/hooks`) ||
    (/^\/settings(?:\.[\w-]+)*\.json$/.test(lower.slice(claude.length)) && lower.startsWith(claude))
  );
}
const resolversAt = (where: WorkRoots, path: string, above = false): OutsideChange | undefined =>
  isResolvers(where, path, above) || isResolvers(where, landing(path), above)
    ? { path, deletes: false, never: RESOLVERS_OWN }
    : undefined;

interface Walk extends State {
  readonly deletes: Deletes;
  /** Reads a trap, which runs at the end. */
  readonly trapped: boolean;
  /** The text the command itself writes to a file, by its path. */
  readonly written: Map<string, string>;
  /** The links the command itself makes, and where they lead. */
  readonly links: Map<string, string>;
  /** All that the variable of a loop holds in turn: a database is judged for each of them. */
  readonly loops: Map<string, ReadonlyArray<string | undefined>>;
  /** What a shell or a block hands on to the commands in it: `bash -c 'mysql shop' < a.sql`. */
  readonly input?: { readonly of: Simple; readonly subs: ReadonlyArray<string> } | undefined;
  /** What stands in files by now, for the programs that read them. */
  readonly files: Files;
  /** Looks for this alone, past all else that it changes. */
  readonly only?: Only;
  /** Whether each body for Invoyer so far holds only a ticket's own fields, where that is asked. */
  readonly bodies?: { areOwn: boolean };
  /** What the functions of the text are given first, wherever they are called. */
  calls?: ReadonlyArray<string | undefined>;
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

/** A repository between `path` and the folder `top`. */
const inRepository = (path: string, top: string): boolean =>
  within(path, top) &&
  (NodeFS.existsSync(NodePath.join(path, ".git")) || inRepository(NodePath.dirname(path), top));

/** What changes when links lead a path of the roots elsewhere. A deleted or moved link is not followed itself. */
function landed(where: WorkRoots, path: string, itself = false): OutsideChange | undefined {
  const to = taken(path, !itself);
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

/** Why nobody is asked about this command: it changes the app or its checks, or takes something from the host. */
export const isRefused = (command: string, where: WorkRoots): string | undefined =>
  walked(command, where, "refused").found?.never;

/** Whether all that the command sends to a ticket from a file or a variable is the work's own fields. */
export function sendsOwn(command: string, where: WorkRoots): boolean {
  const bodies = { areOwn: true };
  const { deletes, found } = walked(command, where, undefined, bodies);
  return bodies.areOwn && found === undefined && !deletes.whole.cut;
}

function walked(command: string, where: WorkRoots, only?: Only, bodies?: { areOwn: boolean }) {
  const deletes: Deletes = { unknown: false, whole: { cut: false, text: 0 }, reads: 0, later: [] };
  const state: Walk = {
    where,
    cwd: where.cwd,
    vars: new Map(),
    deletes,
    trapped: false,
    written: new Map(),
    links: new Map(),
    loops: new Map(),
    files: noFiles(),
    ...(only === undefined ? {} : { only }),
    ...(bodies === undefined ? {} : { bodies }),
  };
  const found = walk(command, state, 0) ?? first(deletes.later, (again) => again(state));
  return { deletes, found };
}
/** The marks at a path, by its own name or by where its links lead. */
const marksAt = (path: string): OutsideChange | undefined =>
  MARKS.test(path) || MARKS.test(landing(path))
    ? { path, deletes: false, never: SIGN_OFF_MARKS }
    : undefined;

const soughtAt = (only: Only, where: WorkRoots, path: string, above = false) =>
  only === "marks"
    ? marksAt(path)
    : only === "refused"
      ? resolversAt(where, path, above)
      : undefined;

/** Folders of the home folder that hold programs or their settings. */
const PROGRAMS = /^(?:library|applications|bin|sbin)(?:\/|$)/i;
/** An empty folder runs nothing, but where programs look for their own. */
const isPlainFolder = (where: WorkRoots, path: string) =>
  [path, landing(path)].every((at) => {
    const name = NodePath.relative(within(at, where.home) ? where.home : landing(where.home), at);
    return name !== "" && !/(?:^|\/)\./.test(name) && !PROGRAMS.test(name);
  });
/** Folders of the home folder for papers: what lies there is opened by hand, and no program obeys it. */
const PAPERS = /^(?:backups|desktop|documents|downloads|movies|music|pictures)\/./i;
/** A new file there: not hidden, and in no repository, whose programs could run it. */
const isNewPaper = (where: WorkRoots, path: string) =>
  [path, landing(path)].every((at) => {
    const home = within(at, where.home) ? where.home : landing(where.home);
    const name = NodePath.relative(home, at);
    return (
      PAPERS.test(name) && !/(?:^|\/)\./.test(name) && !inRepository(NodePath.dirname(at), home)
    );
  });

/**
 * In the main folder of the chat's own repository, where nothing is lost that git doesn't hold. Hidden
 * files there are settings of git, of editors and of hooks.
 */
const isInMain = (where: WorkRoots, path: string) =>
  where.main !== undefined &&
  [path, landing(path)].every((at) => {
    const main = within(at, where.main!) ? where.main! : landing(where.main!);
    return within(at, main) && !/(?:^|\/)\./.test(NodePath.relative(main, at));
  });

/** Claude's notes on this chat's project, or the owner's rules for its tests: text that its chats read. */
function ownNote(where: WorkRoots, path: string): "note" | "rules" | undefined {
  const projects = [where.roots[0], where.linked?.to, where.main].flatMap((at) => at ?? []);
  const folders = projects.map((at) => at.replace(/[^a-zA-Z0-9]/gu, "-"));
  const names = [
    ...projects.map((at) => NodePath.basename(at)),
    ...[...(where.repositories ?? [])].map((at) => NodePath.basename(at)),
  ].map((name) => name.toLowerCase());
  const kinds = [path, landing(path)].map((at) => {
    const name = NodePath.relative(within(at, where.home) ? where.home : landing(where.home), at);
    const [, folder] = /^\.claude\/projects\/([^/]+)\/memory\/[^/]+\.md$/.exec(name) ?? [];
    if (folder !== undefined) return folders.includes(folder) ? "note" : undefined;
    const [, rules] = /^\.claude\/test-rules\/([^/]+)\.md$/.exec(name) ?? [];
    return rules !== undefined && names.includes(rules.toLowerCase()) ? "rules" : undefined;
  });
  return kinds[0] === kinds[1] ? kinds[0] : undefined;
}

/** What a command does to a file: brings a new one or adds to it, edits it, or puts another in its place. */
type Writes = "folders" | "adds" | "edits" | "replaces";
/** Whether a write outside the session's folders loses nothing and steers no program. */
function mayWrite(where: WorkRoots, path: string, how: Writes): boolean {
  if (where.isLive === true) return false;
  const note = ownNote(where, path);
  return (
    note === "note" ||
    (note === "rules" && how !== "replaces") ||
    isOwnBackup(path, where) ||
    (isInMain(where, path) && canGo(path, where, true)) ||
    (how === "folders" && isPlainFolder(where, path)) ||
    (isNewPaper(where, path) && isNewSince(path, where))
  );
}
/** Takes away what needs no question. */
const unlessHarmless = (
  where: WorkRoots,
  found: OutsideChange | undefined,
  how: Writes,
): OutsideChange | undefined =>
  found?.path !== undefined &&
  found.never === undefined &&
  found.says === undefined &&
  found.root !== true &&
  mayWrite(where, found.path, how)
    ? undefined
    : found;
/** A delete goes into the folder a link leads to when a `/` stands behind it. */
const isFollowed = (word: string) => /\/\.?$/.test(word);
/** What a delete takes that the chat didn't make itself. */
const mayDelete = (where: WorkRoots, path: string, follows: boolean) =>
  where.isLive !== true &&
  (isOwnBackup(path, where, taken(path, follows)) || ownNote(where, path) === "note");
const isInProject = (where: WorkRoots, path: string) =>
  [where.roots[0] ?? "/", landing(where.roots[0] ?? "/")].some((root) => within(path, root));
/** In the owner's own checkout: a file that git can't bring back. */
const losesHere = (where: WorkRoots, path: string, follows = false): OutsideChange | undefined =>
  where.isOwners === true &&
  isInProject(where, taken(path, follows)) &&
  !canGo(path, where, follows)
    ? { path, deletes: true, says: `It deletes ${path}, and git can't bring that back.` }
    : undefined;

/** The file a tool call writes, when it lies outside the roots or rules this repository's git. */
export function fileOutside(
  file: string,
  where: WorkRoots,
): { readonly file: string; readonly change: OutsideChange } | undefined {
  const named = file.replace(/^~(?=\/|$)/, where.home);
  const ways = [NodePath.resolve, physically];
  const marks = first(ways, (resolved) => {
    const at = resolved(where.cwd, named);
    return marksAt(at) ?? resolversAt(where, at);
  });
  if (marks !== undefined) return { file: marks.path!, change: marks };
  return first(ways, (resolved) => {
    const target = resolved(where.cwd, named);
    const change =
      rulesGit(where, target) ??
      unlessHarmless(
        where,
        inside(where, target) ? landed(where, target) : { path: target, deletes: false },
        // the tool takes no file that the chat hasn't read
        "edits",
      );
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
  const isTooMuch = (deletes.whole.text += text.length) > MAX_TEXT || ++deletes.reads > MAX_READS;
  if (depth > MAX_DEPTH || isTooMuch) {
    deletes.whole.cut = true;
    deletes.unknown ||= isTooMuch;
    return undefined;
  }
  const names = state.bodies && functionsIn(text);
  for (const { commands, subs } of read(text)) {
    const calls = commands.flatMap(({ words }) => {
      const [name = "", given] = names?.size ? split(words).command : [];
      return names?.has(name) ? [given] : [];
    });
    if (calls.length > 0) state.calls = calls;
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

function judge(
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: Walk,
  depth: number,
  final = false,
): OutsideChange | undefined {
  /** Where a link that this command made leads, which the disk does not know yet. */
  const throughLinks = (word: string, path: string | undefined) => {
    if (path === undefined || state.links.size === 0) return path;
    const takesLink = /^(?:ln|rm|mv|unlink)$/.test(
      NodePath.basename(split(simple.words).command[0] ?? ""),
    );
    let to = path;
    for (const [link, target] of [...state.links].toReversed())
      if (within(to, link) && (to !== link || !takesLink || isFollowed(word)))
        to = NodePath.join(target, NodePath.relative(link, to));
    return to;
  };
  const at = (word: string) => throughLinks(word, place(word, subs, state));
  const led = (word: string) => throughLinks(word, place(word, subs, state, physically));
  /** What `find` says about the place a word names, as the text has it and as the system does. */
  const either = (word: string, find: (path: string) => OutsideChange | undefined, above = false) =>
    first([at, led], (to) => {
      const path = to(word);
      return path === undefined
        ? undefined
        : state.only
          ? soughtAt(state.only, state.where, path, above)
          : find(path);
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
  const written =
    (how: Writes) =>
    (word: string): OutsideChange | undefined =>
      unlessHarmless(state.where, changed(word), how);
  const moved = (word: string): OutsideChange | undefined =>
    either(
      word,
      (path) =>
        rulesGit(state.where, path, false) ??
        (deletable(state.where, path)
          ? landed(state.where, path, !isFollowed(word))
          : mayDelete(state.where, path, isFollowed(word))
            ? undefined
            : { path, deletes: false, root: inside(state.where, path) }),
      true,
    );
  /** A copy into a folder takes the place of what has its name there. */
  const lands = (sources: ReadonlyArray<string>, into: string) => {
    const folder = at(into);
    const isFolder =
      tool !== "rsync" &&
      tool !== "ditto" &&
      folder !== undefined &&
      NodeFS.statSync(folder, { throwIfNoEntry: false })?.isDirectory() === true;
    const from = sources.filter((source) => source !== into);
    return isFolder && from.length > 0
      ? first(from, (source) => {
          const name = plain(filledIn(source, state)).replace(
            tool === "scp" ? /^[^/]+:/ : /^$/,
            "",
          );
          const to = `${into}/${NodePath.basename(name)}`;
          // onto itself, through a link the command made, it changes nothing
          return at(to) === at(source) ? undefined : written("replaces")(to);
        })
      : written("replaces")(into);
  };
  /** `cp -r ../x/.git .` brings the repository's rules along. */
  const copied = (sources: ReadonlyArray<string>, into: string) =>
    lands(sources, into) ??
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
  const gone = (word: string) =>
    either(word, (path) => losesHere(state.where, path, isFollowed(word)));
  const wiped = deleted((word) => moved(word) ?? gone(word));
  /** What is in the folder goes, not the folder. */
  const emptied = deleted(
    (word) => either(word, () => undefined, true) ?? changed(word) ?? gone(word),
  );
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
  const { group } = simple;
  if (state.only === undefined && group !== undefined && words.length === 0 && isFed(simple)) {
    const handed = { ...child(state), input: { of: simple, subs } };
    const found = first(group, (part) => judge(part, subs, handed, depth));
    if (found !== undefined) return found;
  }
  if (words[0] !== "[[") {
    const outputs = redirects.filter(({ op }) => op.includes(">"));
    const found = first(outputs, ({ op, target }) =>
      written(op.includes(">>") ? "adds" : "replaces")(target),
    );
    if (found !== undefined) return found;
    for (const { op, target } of outputs) {
      const path = at(target);
      if (path === undefined || isDevice(path)) continue;
      state.written.set(path, printed(simple).join("\n"));
      if (state.only === undefined) notes(simple, subs, state, { path, adds: op.includes(">>") });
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
      if (hasValueBehind(wrapper, words[0] ?? "")) words = words.slice(2);
      else if (/^(-.*|\w+=.*|[0-9.]+[smhd]?|(SIG)?(KILL|TERM|INT|HUP|QUIT))$/s.test(words[0] ?? ""))
        words = words.slice(1);
      else break;
    }
    named();
  }
  const [program, ...args] = words;
  if (program === undefined) {
    // `$(<file)`
    const reads = redirects.flatMap(({ op, target }) => (op === "<" ? [at(target)] : []));
    const why =
      state.only === "refused" ? readsSecretFile("cat", [], reads, state.where.home) : undefined;
    return why === undefined ? undefined : { path: undefined, deletes: false, never: why };
  }
  const isOwnFile = (file: string) => {
    const path = at(file);
    return (
      path !== undefined &&
      inside(state.where, path) &&
      landed(state.where, path) === undefined &&
      losesHere(state.where, path, true) === undefined
    );
  };
  // a client that is told what to run reads nothing
  const inherited =
    isFed(simple) || args.some((arg) => /^(?:-\w*[ec]|--(?:execute|command)(?:=.*)?)$/s.test(arg))
      ? undefined
      : state.input;
  /** What a database program deletes, run here or in a container. */
  const losesData = (
    run: string,
    told: ReadonlyArray<string>,
    folder = at("."),
    /** What gives it its input, and that it runs in a container, where no file here counts. */
    {
      of,
      isInside,
      isContained = false,
    }: {
      readonly of: Simple;
      readonly isInside: boolean;
      readonly isContained?: boolean;
    } = { of: inherited?.of ?? simple, isInside: false },
  ): OutsideChange | undefined => {
    const isRunner =
      /^(?:composer|npm|pnpm|yarn|bun|lerd|herd|sail|valet|ddev|lando|uv|poetry)$/.test(run);
    if (isRunner || /^(?:docker|podman|docker-compose|podman-compose|nerdctl)$/.test(run)) {
      // `lerd db:shell`, `lerd db shell`
      const [, second] = told;
      const db = told.findIndex((arg) => /^db:(?:shell|import)$/.test(arg));
      if (run === "lerd" && db >= 0)
        return losesData(told[db]!, told.slice(db + 1), folder, {
          of,
          isInside: false,
          isContained: told[db] === "db:shell",
        });
      if (run === "lerd" && told[0] === "db" && /^(?:shell|import)$/.test(second ?? ""))
        return losesData(`db:${second!}`, told.slice(2), folder, {
          of,
          isInside: false,
          isContained: second === "shell",
        });
      const start = isRunner ? 0 : told.findIndex((arg) => /^(?:exec|run)$/.test(arg));
      const shell = told.findIndex(
        (arg, i) => i >= start && SHELLS.includes(NodePath.basename(arg)),
      );
      if (start < 0) return undefined;
      const code = shell < 0 ? [] : interpreted("sh", told.slice(shell + 1)).code;
      const inner = code.flatMap((text) => read(plain(text)).flatMap(({ commands }) => commands));
      const itself = { ...of, words: told.slice(isRunner ? 0 : start + 1) };
      for (const part of [...inner, itself]) {
        const { command } = split(part.words);
        for (let from = 0; from < command.length; from++) {
          const found = losesData(
            NodePath.basename(plain(command[from]!)),
            command.slice(from + 1),
            folder,
            // a shell in there hands on what it is given itself
            {
              of: isFed(part) ? part : of,
              isInside: isFed(part) && part !== itself,
              isContained: true,
            },
          );
          if (found !== undefined) return found;
        }
      }
      return undefined;
    }
    const set = (name: string) =>
      assigned.find((one) => one.name === name)?.value ??
      words.flatMap((word) =>
        word.startsWith(`${name}=`) ? [word.slice(name.length + 1)] : [],
      )[0] ??
      simple.words.flatMap((word) =>
        word.startsWith(`${name}=`) ? [word.slice(name.length + 1)] : [],
      )[0] ??
      (state.vars.has(name)
        ? NodePath.basename(lookup(name, state) ?? "") || undefined
        : undefined);
    const own = isInside ? { ...state, files: { ...noFiles(), changed: true } } : state;
    const text = isFed(of) ? textFed(of, of === inherited?.of ? inherited.subs : subs, own) : "";
    const loss = deletesData(
      run,
      told.map((word) => plain(filledIn(word, state))),
      {
        where: state.where,
        inputs: (text === undefined ? given(of).map((one) => filledIn(one, state)) : [text]).map(
          plain,
        ),
        // also where a statement is one that only the run knows: `echo "$SQL" | mysql`
        reads:
          text === undefined ||
          /(?:^|;)\s*["']?(?:[\u0000`]|\$[{(\w])|\b(?:drop|truncate|delete|alter)\s*(?:[\u0000`]|\$[{(\w])/i.test(
            text,
          ),
        textOf: (file) => {
          const known = isContained ? undefined : fileText(at(file), state);
          return known === undefined ? undefined : plain(known);
        },
        isOwnFile,
        folder,
        set,
      },
    );
    return loss && losing(loss);
  };
  // this Mac's file system ignores case, so RM runs rm
  const tool = NodePath.basename(program)
    .toLowerCase()
    // GNU's own beside this Mac's: `gsed`, `gtar`
    .replace(
      /^(?:g(?=(?:rm|rmdir|mv|cp|ln|sed|tar|dd|tee|touch|truncate|install|sort|find|shred|unlink|mkdir|cat|head|tail|chmod|chown)$)|bsd(?=tar$))/,
      "",
    );
  const act =
    state.only === undefined || state.only === "stops"
      ? acts(tool, args.map(plain), state.only)
      : undefined;
  if (act !== undefined) return act;
  if (tool === "gh" && state.only === undefined) {
    const around = ["GH_REPO", "GH_HOST"].flatMap((name) => {
      const set = simple.words.flatMap((word) =>
        word.startsWith(`${name}=`) ? [plain(filledIn(word.slice(name.length + 1), state))] : [],
      );
      return state.vars.has(name) ? [...set, lookup(name, state) ?? "$"] : set;
    });
    const folder = at(".");
    // outside its own folders it is another repository's
    if (folder === undefined || !inside(state.where, folder)) around.push("$");
    if (
      writesElsewhere(
        args.map((arg) => plain(filledIn(arg, state))),
        around,
        state.where,
      )
    )
      return { path: undefined, deletes: false, says: WRITES_TO_PEOPLE };
  }
  if (state.only === "refused" && tool === "sqlite3") {
    const [file, ...sql] = args.filter((arg) => !arg.startsWith("-"));
    const texts = [...sql, ...given(simple)].map(plain);
    if (file !== undefined && !(texts.length > 0 && texts.every(readsSql)))
      return either(file, () => undefined);
  }
  /** Judges what is sent to Invoyer; the run of a function is judged with what it is given. */
  const checksBodies = () => {
    const { bodies } = state;
    if (bodies?.areOwn !== true || tool !== "curl" || (simple.later && !final)) return;
    const told = webParts(args);
    // one that only the run knows can be Invoyer's too
    if (!told.addresses.some((one) => /invoyer\.cloud|[$\u0000]/.test(filledIn(one, state))))
      return;
    const isJson = args.some((arg) => arg === "--json" || IS_JSON.test(filledIn(arg, state)));
    bodies.areOwn = told.bodies
      .flatMap((body) => (/^[$\u0003]\{?1\}?$/.test(body) ? (state.calls ?? [undefined]) : [body]))
      .every(
        (body) => body !== undefined && sendsOwnFields(body, simple, subs, { ...state, isJson }),
      );
  };
  const losesAny = () => {
    checksBodies();
    return losesData(tool, args, tool === "artisan" ? at(NodePath.dirname(program)) : at("."));
  };
  const database =
    state.only === undefined
      ? (losesAny() ??
        first([...state.loops], ([name, values]) => {
          const held = state.vars.get(name);
          // set anew in the loop, it holds that
          if (
            held !== undefined &&
            !values.some((value) => value === held || braces(held).includes(value ?? ""))
          )
            return undefined;
          const found = first(values, (value) => {
            state.vars.set(name, value);
            return losesAny();
          });
          state.vars.set(name, held);
          return found;
        }))
      : undefined;
  if (database !== undefined) return database;
  if (state.only === undefined)
    ran(simple, subs, state, tool, args, isDatabaseShell(tool, args.map(plain)));
  if (
    state.only === "refused" &&
    tool === "gh" &&
    toldTo(args.map(plain)).some((told) => TAKES_BRANCH.test(told))
  )
    return { path: undefined, deletes: false, never: FORCED };
  if (state.only === "refused") {
    const told = args.map((arg) => plain(filledIn(arg, state)));
    const words = namesFiles(tool, args).flatMap(braces);
    const into = COPIES.test(tool)
      ? optionsOf(args, "t", (long) => isCut(long, "--target-directory")).find(
          ({ option }) => option === "-t" || isCut(option, "--target-directory"),
        )?.value
      : undefined;
    const isCopy =
      (COPIES.test(tool) && (into !== undefined || words.length > 1)) ||
      (copiesHere(tool, words) && words.length > 1);
    const to = into ?? words.at(-1) ?? ".";
    const copy = isCopy
      ? {
          to: at(to),
          isFolder:
            into !== undefined ||
            /(?:^|\/)\.{0,2}$/.test(plain(to)) ||
            NodeFS.statSync(at(to) ?? "", { throwIfNoEntry: false })?.isDirectory() === true,
        }
      : undefined;
    /** A text that only speaks of a file is none. */
    const isFile = (word: string) => !/\s/.test(word) || NodeFS.existsSync(at(word) ?? "");
    const read = (isCopy && into === undefined ? words.slice(0, -1) : words).filter(isFile);
    // `--cert ~/.ssh/id_rsa`: a sign-in is for no option either
    const stores = args
      .map((arg) => arg.replace(/^--?[\w-]+=/, ""))
      .filter((word) => isSignInStore(at(word) ?? "/", state.where.home));
    const input = redirects.flatMap(({ op, target }) => (/^<>?$/.test(op) ? [at(target)] : []));
    const { home } = state.where;
    const paths = [...read, ...stores].map(at);
    const why = printsSecret(tool, told)
      ? HANDS_OUT
      : // by its own name, and by where links lead it
        first([(path: string) => path, landing], (way) => {
          const go = (path: string | undefined) => path && way(path);
          const [named, given] = [paths.map(go), input.map(go)];
          return (
            readsSecretFile(tool, told, [...named, ...given], home, copy) ??
            // what it does with what it reads is not known
            (/^(?:[ef]?grep|wc|ssh)$/.test(tool)
              ? undefined
              : readsSecretFile("cat", [], given, home))
          );
        });
    if (why !== undefined) return { path: undefined, deletes: false, never: why };
  }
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
    state.loops.set(args[0] ?? "", list.flatMap(braces).map(valued));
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
        walk(
          plain(filledIn(text, state)),
          {
            ...state,
            vars: new Map(),
            input: code.length > 0 && isFed(simple) ? { of: simple, subs } : state.input,
          },
          depth + 1,
        ),
      ) ?? ownScript(file)
    );
  }
  if (CODE.test(tool)) {
    const { code } = interpreted(tool, args);
    const isTinker = tool === "php" && args.some((arg) => plain(arg) === "tinker");
    const executed = args.flatMap((arg, i) =>
      arg.startsWith("--execute=")
        ? [arg.slice(10)]
        : arg === "--execute"
          ? [args[i + 1] ?? ""]
          : [],
    );
    const texts =
      isTinker && executed.length > 0 ? executed : code.length === 0 ? given(simple) : code;
    if (
      state.only === undefined &&
      texts.some((text) => codeDeletesData(plain(text), tool === "php", state.where))
    )
      return losing({ name: undefined });
    if (state.only === undefined && texts.some((text) => mailsOut(plain(text), tool === "php")))
      return { path: undefined, deletes: false, says: SENDS_MAIL };
    /** What it runs is judged for what it names; a target that only the code knows is not asked about. */
    const runs = (text: string) => {
      const deletes: Deletes = { ...state.deletes, unknown: false, reads: 0, later: [] };
      return walk(text, { ...child(state), vars: new Map(), deletes }, depth + 1);
    };
    const found = first(texts, (text) => codeChanges(plain(text), state, runs));
    if (found !== undefined || tool !== "perl") return found;
  }
  if (DELETERS.includes(tool)) {
    const found = first(paths, wiped);
    // `xargs` hands it targets that are not written here
    return found ?? (fed ? unknownDelete() : undefined);
  }
  if (CHANGERS.includes(tool)) {
    const isAdding = tool === "touch" || args.some((arg) => /^-\w*a|^--append$/.test(arg));
    const how =
      tool === "mkdir" ? "folders" : tool !== "truncate" && isAdding ? "adds" : "replaces";
    return first(paths, written(how));
  }
  if (MODES.includes(tool))
    return first(args.some((arg) => /^-[rwxXst]+$/.test(arg)) ? paths : paths.slice(1), changed);
  if (tool === "mv") {
    const into = valueOf("-t", "--target-directory");
    const sources = into === undefined ? paths.slice(0, -1) : paths.filter((file) => file !== into);
    const to = into ?? paths.at(-1) ?? ".";
    // in the project it only has another name; in a temp folder it is as good as gone
    const stays = isInProject(state.where, landing(at(to) ?? ""));
    return (
      first(sources, (word) => moved(word) ?? (stays || state.only ? undefined : gone(word))) ??
      copied(sources, to)
    );
  }
  if (COPIERS.includes(tool)) {
    const into =
      (tool === "rsync" ? undefined : valueOf("-t", "--target-directory")) ??
      (paths.length > 1 ? paths.at(-1) : undefined);
    const aside =
      tool === "rsync"
        ? args.flatMap((arg, index) => {
            const own =
              /^--(?:backup-dir|log-file|partial-dir|temp-dir|write-batch)(?:=(.*))?$/s.exec(arg);
            return own === null ? [] : [own[1] ?? args[index + 1] ?? "."];
          })
        : [];
    const besides = first(aside, written("replaces"));
    if (besides !== undefined) return besides;
    if (into === undefined || (/^(?:rsync|scp)$/.test(tool) && /^[^/]+:/.test(plain(into))))
      return undefined;
    if (tool === "rsync" && args.some((arg) => /^--(?:del|remove-source-files)/.test(arg)))
      return args.some((arg) => arg.startsWith("--remove-source"))
        ? first(paths.slice(0, -1), wiped)
        : emptied(into);
    const isLink = tool === "ln" && args.some((arg) => /^-\w*s|^--s/.test(arg));
    const found = copied(paths, into);
    if (found !== undefined || !isLink) return found;
    const isIn =
      /(?:^|\/)\.{0,2}$/.test(plain(into)) ||
      NodeFS.statSync(at(into) ?? "", { throwIfNoEntry: false })?.isDirectory() === true;
    for (const source of paths.filter((one) => one !== into)) {
      const to = filledIn(source, state);
      // a folder that the command makes first takes the link in, and the disk doesn't show it yet
      for (const word of [...(isIn ? [] : [into]), `${into}/${NodePath.basename(to)}`]) {
        const link = at(word);
        // a relative one starts where the link lies
        const target = /^[/~$\u0000]/.test(to) ? at(source) : link && NodePath.join(link, "..", to);
        if (link !== undefined && target !== undefined && target !== link)
          state.links.set(link, target);
      }
    }
    return undefined;
  }
  const writes = Object.hasOwn(WRITES_TO, tool) ? WRITES_TO[tool]! : undefined;
  if (writes !== undefined) {
    const isName = (option: string) =>
      writes.names.includes(option) || (tool !== "curl" && isCut(option, ...writes.names));
    const given = optionsOf(args, writes.letters, isName).filter(({ option }) => isName(option));
    // `curl -O` and a plain `wget` write where the shell stands
    const here =
      tool === "wget"
        ? files.length > 0
        : tool === "curl" && args.some((arg) => /^(-(?=\w*O)\w*|--remote-name(-all)?)$/.test(arg));
    // the others name a log or a list, and the page still lands where the shell stands
    const isPlaced = given.some(({ option }) =>
      tool === "wget"
        ? /^(?:-[OP]$|--(?:output-d|d))/.test(option)
        : tool !== "curl" || option === "--output-dir",
    );
    // `-w '%output{file}…'`
    const told =
      tool === "curl"
        ? args.flatMap((arg) => [...arg.matchAll(/%output\{(?:>>)?((?:(?!%output\{)[^}])*)\}/g)])
        : [];
    const named = [...given.map(({ value }) => value), ...told.map(([, file]) => file!)];
    const into = [...named, ...(here && !isPlaced ? ["."] : [])];
    return first(
      into.filter((word) => word !== "-"),
      (word) => (word === "." ? changed(word) : written("replaces")(word)),
    );
  }
  if (tool === "dd")
    return first(
      args.filter((arg) => arg.startsWith("of=")),
      (arg) => written("replaces")(arg.slice(3)),
    );
  if (EDITORS.includes(tool)) {
    if (!args.some((arg) => IN_PLACE.test(arg))) return undefined;
    const scripts = args.flatMap((arg, index) => (/^-\w*[ef]$/.test(arg) ? [index + 1] : []));
    // `-es/a/b/` holds its code itself
    const holds = scripts.length > 0 || args.some((arg) => /^-[a-zA-Z0]*[ef]./.test(arg));
    if (!holds) return first(files.slice(1), written("edits"));
    return first(
      args.filter((arg, index) => !arg.startsWith("-") && arg !== "" && !scripts.includes(index)),
      written("edits"),
    );
  }
  if (tool === "tar") {
    const letters = "bCfIKTXsHgNV";
    const [mode = "", ...rest] = args;
    // `xzfC a.tgz x`: the letters take the words behind them in turn
    const old = mode.startsWith("-") ? "" : mode;
    const taken = Array.from(old).filter((letter) => letters.includes(letter));
    const given = [
      ...Array.from(old).map((letter) => ({
        option: `-${letter}`,
        value: letters.includes(letter) ? (rest[taken.indexOf(letter)] ?? "") : "",
      })),
      ...optionsOf(old === "" ? args : rest.slice(taken.length), letters, (long) =>
        isCut(long, "--directory", "--file", "--exclude", "--files-from"),
      ),
    ];
    const has = (letter: RegExp, ...longs: ReadonlyArray<string>) =>
      given.filter(({ option }) => letter.test(option) || isCut(option, ...longs));
    if (has(/^-x$/, "--extract", "--get").length > 0) {
      const into = has(/^-C$/, "--directory", "--cd").map(({ value }) => value);
      return first(into.length > 0 ? into : ["."], changed);
    }
    const archive = has(/^-f$/, "--file").at(-1)?.value;
    return has(/^-[cru]$/, "--create", "--append", "--update").length > 0 &&
      archive !== undefined &&
      archive !== "-"
      ? written("replaces")(archive)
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
    const shown =
      state.only === "refused"
        ? (readsSecretFile(runs, [], searched.map(at), state.where.home) ??
          (readsSecretFile(runs, [], ["/.env"], state.where.home) && findsSecret(args.map(plain))))
        : undefined;
    if (shown !== undefined) return { path: undefined, deletes: false, never: shown };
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
    if (state.only === "refused" && command === "push" && takesFromHost(rest.map(plain)))
      return { path: undefined, deletes: false, never: FORCED };
    const here = at(places[0]!);
    const drops =
      state.only === undefined && state.where.isOwners === true && here !== undefined
        ? dropsOwners(command, rest.map(plain), here, state.where)
        : undefined;
    if (drops !== undefined) return drops;
    return (
      gitChanges(command, rest, places, leaves, deleted(leaves)) ?? ofBranch(command, rest, here)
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
    if (
      /^(?:-[Cc]|--(?:git-dir|work-tree|namespace|config-env|super-prefix|attr-source))$/.test(
        args[at]!,
      )
    )
      at += 1;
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
  if (command === "clean" && !rest.some((arg) => /^(-(?=[a-z]*n)[a-z]*|--dry-run)$/.test(arg)))
    return first(places, emptied);
  const changes =
    GIT_CHANGES.includes(command) ||
    (command === "stash" && !["list", "show"].includes(rest[0] ?? "")) ||
    (command === "branch" && rest.some((arg) => /^-[dDmMfcC]$/.test(arg)));
  return changes ? first(places, changed) : undefined;
}

/** In the owner's own checkout: what git throws away there that was not the chat's. */
function dropsOwners(
  command: string,
  rest: ReadonlyArray<string>,
  folder: string,
  where: WorkRoots,
): OutsideChange | undefined {
  if (!isInProject(where, landing(folder)) || !NodeFS.existsSync(folder)) return undefined;
  if (command === "clean")
    return rest.some((arg) => /^(?:-(?=[a-z]*n)[a-z]*|--dry-run)$/.test(arg)) ||
      canGo(folder, where)
      ? undefined
      : { path: undefined, deletes: false, says: "It deletes files that git doesn't hold." };
  const isForced = rest.some(
    (arg) => /^-[a-zA-Z]*f/.test(arg) || isCut(arg, "--force", "--discard-changes"),
  );
  const named = rest.filter((arg) => !arg.startsWith("-"));
  const paths = rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : named;
  const throws =
    (command === "reset" && rest.some((arg) => isCut(arg, "--hard", "--merge", "--keep"))) ||
    (/^(?:checkout|switch)$/.test(command) && isForced);
  const files =
    (command === "restore" &&
      (!rest.some((arg) => /^(?:-S|--staged)$/.test(arg)) ||
        rest.some((arg) => /^-\w*W/.test(arg) || isCut(arg, "--worktree")))) ||
    (command === "checkout" && (rest.includes("--") || named.includes(".")))
      ? paths
      : [];
  return (throws && holdsOthersChanges(folder, where)) ||
    files.some((file) =>
      file === "." || file.startsWith(":")
        ? holdsOthersChanges(folder, where)
        : !canGo(NodePath.resolve(folder, file), where) &&
          NodeFS.existsSync(NodePath.resolve(folder, file)),
    )
    ? {
        path: undefined,
        deletes: false,
        says: "It throws away changes in your project that are in no commit.",
      }
    : undefined;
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
  /** How the code writes to this path: what it has read before, it edits. */
  const how = (call: string, literal: string): Writes | undefined => {
    if (/mkdir|makedirs|touch/.test(call) || /,\s*(?:mode\s*=\s*)?['"][^'"]*a[^'"]*$/.test(call))
      return "adds";
    if (/rename|replace|move|chmod|chown|utimes/.test(call)) return undefined;
    const path = `(['"\`])${literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`;
    const isRead = new RegExp(
      String.raw`\b(?:open|readFile\w*|file_get_contents|fopen|read)\(\s*${path}(?:\s*\)|\s*,\s*(?:encoding|['"](?:r|utf))|\s*,\s*\{)|${path}\.(?:read_text|read_bytes|open)\(`,
    );
    return isRead.test(code) ? "edits" : "replaces";
  };
  const left = (deletes: boolean, literal: string, more: boolean, writes?: Writes) => {
    if (!/^[/~.]|\.\./.test(literal) || (!/^[/~]/.test(literal) && state.cwd === undefined))
      return undefined;
    const named = `${literal}${more ? "…" : ""}`.replace(/^~(?=\/|$)/, state.where.home);
    return first([NodePath.resolve, physically], (resolved) => {
      const path = resolved(state.cwd ?? "/", named);
      if (state.only) return soughtAt(state.only, state.where, path, deletes);
      const rules = rulesGit(state.where, path, !deletes);
      if (rules !== undefined) return rules;
      if (isDevice(path)) return undefined;
      if (!(deletes ? deletable : inside)(state.where, path)) {
        if (deletes && mayDelete(state.where, path, isFollowed(literal))) return undefined;
        const change = { path, deletes, root: inside(state.where, path) };
        return writes === undefined ? change : unlessHarmless(state.where, change, writes);
      }
      const change = landed(state.where, path, deletes && !isFollowed(literal));
      if (change === undefined)
        return deletes ? losesHere(state.where, path, isFollowed(literal)) : undefined;
      return deletes || writes === undefined
        ? { ...change, deletes }
        : unlessHarmless(state.where, change, writes);
    });
  };
  const { text, values } = strings(code);
  if (
    state.only === "refused" &&
    values.some((each) =>
      isSignInStore(each.replace(/^~(?=\/)/, state.where.home), state.where.home),
    )
  )
    return { path: undefined, deletes: false, never: HANDS_OUT };
  const secret = state.only === "refused" ? codeReadsSecret(code) : undefined;
  if (secret !== undefined) return { path: undefined, deletes: false, never: secret };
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
      (match) => {
        const deletes = REMOVES.test(match[0]);
        return left(deletes, match[2]!, false, deletes ? undefined : how(match[0], match[2]!));
      },
    ) ??
    first([...text.matchAll(RUNS_TEXT)], ([, index]) => runs(value(index!))) ??
    first([...text.matchAll(RUNS_WORDS)], ([, program = "", , words = ""]) =>
      runs(shellWords(`${program} ${words}`)),
    )
  );
}
