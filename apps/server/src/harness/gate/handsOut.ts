// Programs that print a password, a key or a sign-in, and the files that hold them: no chat reads
// these, and nobody is asked. What a program reads for its own work is not looked at.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- looks at names and at `.gitignore` in one folder, as the rest of the gate does.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a command's text; no IO.
import * as NodePath from "node:path";

import { braces, optionsOf, within } from "./shellText.ts";

export const HANDS_OUT =
  "Passwords, keys and sign-ins are not for a chat to read. Use what your session already has, such as its variables, or tell the owner what is missing.";
const HOLDS_SETTINGS =
  "That file holds passwords, so it is not printed. To see a setting that is none, ask for it by its full name: grep '^APP_ENV=' .env";
const SEARCHES_SETTINGS =
  "This search would show a file that holds passwords. Leave it out with glob: !.env*, or name the files you look for, such as *.ts.";
const KEEPS_NAME =
  "That file holds passwords, so a copy of it keeps a name that says so, such as .env or .env.local.";

/** The program, and what it is told: its words first, then its options. */
const PROGRAMS: ReadonlyArray<readonly [program: RegExp, told: RegExp]> = [
  [/^security$/, /(^| )(find-(generic|internet)-password|dump-keychain|export)( |$)|^-i( |$)/],
  [/^op$/, /(^| )(read|inject|signin|(item|document|environment) (get|read)|item share)( |$)/],
  [/^op$/, /(^| )(service-account create|connect token)( |$)/],
  [
    /^gh$/,
    /^auth (token|git-credential)\b|^auth status\b.* (--show-token|-t)\b|^config get\b.*token/,
  ],
  [/^glab$/, /^auth status\b.* (--show-token|-t)\b|^config get\b.*token/],
  [/^git$/, /(^| )credential(-\S+)? (fill|get)( |$)/],
  [/^(git-credential|docker-credential)(-.*)?$/, /^(fill|get)\b/],
  [
    /^gcloud$/,
    /(^| )(auth (application-default )?print-\S*token|config config-helper|secrets versions access)( |$)/,
  ],
  [
    /^aws$/,
    /(^| )(configure export-credentials|configure get (?!(\S+\.)?(region|output)( |$))|sts (get-(session|federation)-token|assume-role\S*)|secretsmanager (batch-)?get-secret-value|ecr(-public)? get-(login|authorization)\S*|eks get-token|codeartifact get-authorization-token|sso get-role-credentials|iam create-access-key)/,
  ],
  [/^aws$/, /(^| )ssm get-param.* --with-decryption\b/],
  [
    /^az$/,
    /(^| )(account get-access-token|keyvault (secret|key|certificate) (show|download))( |$)/,
  ],
  [/^(npm|pnpm|yarn|bun)$/, /^token\b|^((config|c) )?get\b.*(_auth|_password|token)|^npm token\b/i],
  [/^(heroku|fly|flyctl|supabase|railway|doctl)$/, /(^| )auth:? ?(token|print-token)( |$)/],
  [/^stripe$/, /^config\b.* --list\b/],
  [/^vault$/, /^(read|kv get|print token|token create|unwrap)\b/],
  [
    /^(bw|lpass|gopass|pass|keyring|secret-tool|chamber)$/,
    /^(get|show|export|unlock|lookup|read|list)\b/,
  ],
  [/^doppler$/, /^(secrets|run)\b/],
  [/^sops$/, /(^| )(-d|--decrypt|decrypt|exec-env|exec-file)( |$)/],
  [/^ansible-vault$/, /^(view|decrypt)\b/],
  [/^gpg2?$/, /--export-secret/],
  [/^kubectl$/, /^get secrets?\b.* (-o|--output|--template)/],
];

/** Whether a program's own output is a secret. */
export function printsSecret(tool: string, args: ReadonlyArray<string>): boolean {
  // where it signs in says nothing of what it does
  const isPlace = (arg: string) =>
    tool === "gh" && /^(?:-h|-R|-u|--(?:hostname|repo|user))$/.test(arg);
  const kept = args.filter((_, at) => !isPlace(args[at - 1] ?? ""));
  const told = [
    ...kept.filter((arg) => !arg.startsWith("-")),
    ...kept.filter((arg) => arg.startsWith("-")),
  ].join(" ");
  return PROGRAMS.some(([program, does]) => program.test(tool) && does.test(told));
}

/** Where programs keep their sign-ins below the home folder. Claude's sandbox hides most of them. */
const STORES = [
  ".ssh",
  ".aws",
  ".azure",
  ".okta",
  ".gnupg",
  ".config/gcloud",
  ".config/gh/hosts.yml",
  ".config/glab-cli",
  ".config/op",
  ".config/git/credentials",
  ".git-credentials",
  ".netrc",
  ".pgpass",
  ".npmrc",
  ".vault-token",
  ".terraform.d/credentials.tfrc.json",
  ".terraformrc",
  ".docker/config.json",
  ".kube/config",
  ".claude/.credentials.json",
  ".claude/.credentials.json.sealed",
  ".claude/.device-keys.json",
  "library/keychains",
];
/** They name servers and public keys. */
const PUBLIC_IN_SSH = /^\.ssh\/(?:config|known_hosts|allowed_signers|[^/]+\.pub)$/;
export function isSignInStore(path: string, home: string): boolean {
  const name = NodePath.relative(home.toLowerCase(), path.toLowerCase());
  return STORES.some((store) => within(name, store)) && !PUBLIC_IN_SSH.test(name);
}
/**
 * What a guarded file may be given to: these look at names, change the file, load it, or say how long
 * it is. Any other program could show it, and is refused.
 */
const SHOWS_NOTHING = new Set(
  ". [ alias basename case cd chmod chown command dirname du echo export file for ls mkdir printf read readlink realpath rm rmdir scp security select sftp shred source ssh ssh-add ssh-copy-id ssh-keygen stat tee test touch trash truncate type unlink wc which".split(
    " ",
  ),
);
/** Commands of git that print nothing of a file's content. */
const GIT_SHOWS_NOTHING =
  /^(?:add|check-ignore|checkout|clean|commit|ls-files|mv|reset|restore|rm|stash|status|update-index)$/;
/** An option that hands a program a file for its own work: `--env-file .env`, `--key server.key`. */
const USES =
  /^(?:-i|--?(?:[\w-]+-)?(?:env-?file|key|key-?file|cert|cert-?file|identity(?:-file)?))$/i;

const SETTINGS_FILE = /^\.env(?!\.(?:example|sample|dist|template|tpl)$)(?:\.[\w.-]+)?$/i;
const KEY_FILE =
  /^id_(?:rsa|dsa|ecdsa|ed25519)$|\.(?:key|p12|pfx)$|^(?!.*(?:cert|chain|ca)).*\.pem$/i;
const SEARCHES = /^(?:[ef]?grep|rg|ag|ugrep)$/;
const TAKES_PATTERN = /^(?:[ef]?grep|rg|ag|ugrep|sed|awk|gawk|mawk|jq|yq)$/;
/** What they name is left out, or only narrows what is looked at. */
const LEAVES_OUT = /^--(?:exclude|include|ignore)(?:-[\w-]+)?$/;
/** The words that can be files: what a search looks for is none. */
export function namesFiles(tool: string, args: ReadonlyArray<string>): ReadonlyArray<string> {
  const isLeftOut = (before: string) =>
    LEAVES_OUT.test(before) || (tool === "zip" && before === "-x");
  const words = args.flatMap((given, at) => {
    // `HEAD:.env` is the file in a commit
    const arg = tool === "git" ? given.replace(/^[\w./^~@{}-]*:(?=.)/, "") : given;
    const before = args[at - 1] ?? "";
    // `--file=x`, `if=x`
    const [, option, value] = /^(--?[\w-]+|if)=(.+)$/s.exec(arg) ?? [];
    if (option !== undefined)
      return isLeftOut(option) || (USES.test(option) && tool !== "openssl") ? [] : [value!];
    return arg.startsWith("-") || isLeftOut(before) || (USES.test(before) && tool !== "openssl")
      ? []
      : [arg];
  });
  if (
    !TAKES_PATTERN.test(tool) ||
    args.some((arg) => /^-[a-zA-Z]*[ef]|^--(?:regexp|file)/.test(arg))
  )
    return words;
  const pattern = words.findIndex((word) => !/^\d+$/.test(word));
  return words.filter((_, at) => at !== pattern);
}

/** A setting's name that says it is a password or holds one. */
const SECRET_SETTING =
  /KEY|SECRET|PASS|PWD|TOKEN|CREDENTIAL|PRIVATE|SALT|AUTH|DSN|SID|(?:DATABASE|DB|REDIS|MONGO\w*|AMQP|MAILER)_UR[LI]/i;

/** The end of a name that says so finds that name too: `WORD=` is in `DB_PASSWORD=`. */
const SECRET_ENDS =
  "PASSWORD PASSWD PASS PWD SECRET TOKEN KEY CREDENTIALS SALT AUTH DATABASE_URL DB_URL REDIS_URL MONGO_URL MONGODB_URI MONGODB_URL AMQP_URL MAILER_URL MAILER_DSN".split(
    " ",
  );
const isEnd = (name: string) => SECRET_ENDS.some((end) => end.endsWith(name));
const NAME = String.raw`[A-Z][A-Z0-9_]{2,}`;
/** `^(A|B)=`, or `^A=` and `A=`, one or more of them; nothing behind the `=` that could match without it. */
const OF_SEVERAL = new RegExp(
  String.raw`^(\^?)\((?:\?:)?(${NAME}(?:\|${NAME})*)\)=(?![*?{+])[^|()\n]*$`,
);
const OF_ONE = new RegExp(String.raw`^(\^?)(${NAME})=(?![*?{+])[^|()\n]*$`);

/** Whether a pattern finds settings by their full names, and none that holds a password. */
function namesSettings(pattern: string): boolean {
  const text = pattern.replace(/\\([|()])/g, "$1");
  const several = OF_SEVERAL.exec(text);
  const found =
    several === null
      ? text.split("|").map((each) => OF_ONE.exec(each))
      : several[2]!.split("|").map((name) => ["", several[1]!, name]);
  return found.every(
    (each) =>
      each !== null && !SECRET_SETTING.test(each[2]!) && (each[1] === "^" || !isEnd(each[2]!)),
  );
}

/**
 * A search for settings by their full names. Also one that only counts: what it finds says whether a
 * guess was right. Any option that is not known can show more.
 */
function asksByName(tool: string, args: ReadonlyArray<string>): boolean {
  const isGrep = /grep$/.test(tool) && tool !== "ugrep";
  const given = optionsOf(args, isGrep ? "efmABCdD" : "efmABCEgGrtTjM", (long) =>
    /^--(?:regexp|(?:exclude|include)(?:-dir)?)$/.test(long),
  );
  const isKnown = given.every(
    ({ option }) =>
      option === "" ||
      (isGrep ? /^-[eEFGPinohHsxwaImqclLrR]$/ : /^-[eFinowmqcl]$/).test(option) ||
      /^--(?:regexp|quiet|silent|count|files-with-matches|files-without-match|ignore-case|extended-regexp|line-number|only-matching|no-filename|max-count|colou?r|(?:exclude|include)(?:-dir)?)$/.test(
        option,
      ),
  );
  if (!isKnown) return false;
  const patterns = given.flatMap(({ option, value }) =>
    option === "-e" || option === "--regexp" ? [value] : [],
  );
  const first = given.find(({ option }) => option === "")?.value;
  return (patterns.length > 0 ? patterns : [first ?? ""]).every(namesSettings);
}

const isGuarded = (name: string) => SETTINGS_FILE.test(name) || KEY_FILE.test(name);
/** They bring a file to another place, where it can have another name. */
export const COPIES = /^(?:cp|install|ln|mv|ditto|rsync)$/;
/** Where a copy goes; `undefined` is a place that can't be told. */
export interface CopiedTo {
  readonly to: string | undefined;
  /** It is a folder, in which a file keeps its name. */
  readonly isFolder: boolean;
}

/** Why what a program is told to read is not for a chat. `paths` are the places it reads. */
export function readsSecretFile(
  tool: string,
  args: ReadonlyArray<string>,
  paths: ReadonlyArray<string | undefined>,
  home: string,
  copy?: CopiedTo,
): string | undefined {
  const isShown = !(
    SHOWS_NOTHING.has(tool) ||
    (tool === "git" && GIT_SHOWS_NOTHING.test(gitCommand(args))) ||
    // what it starts for each file is judged with what it is told to find
    tool === "find"
  );
  if (!isShown) return undefined;
  const named = paths.filter((path) => path !== undefined);
  if (named.some((path) => isSignInStore(path, home))) return HANDS_OUT;
  const names = named.map((path) => NodePath.basename(path));
  const isSettings = names.some((name) => SETTINGS_FILE.test(name) || maybeSettings(name));
  if (!isSettings && !names.some((name) => KEY_FILE.test(name))) return undefined;
  if (copy !== undefined)
    // under another name nothing would tell what is in it
    return copy.isFolder || isGuarded(NodePath.basename(copy.to ?? "")) ? undefined : KEEPS_NAME;
  // one that only takes another's place, as `ln -s ../.env`
  if (COPIES.test(tool) && names.length < 2) return undefined;
  if (!isSettings) return HANDS_OUT;
  return SEARCHES.test(tool) && asksByName(tool, args) ? undefined : HOLDS_SETTINGS;
}
const gitCommand = (args: ReadonlyArray<string>) =>
  args.find((arg, at) => !arg.startsWith("-") && !/^-[cC]$/.test(args[at - 1] ?? "")) ?? "";

/** What `find` is told to find, when that is a guarded file by its name. */
export const findsSecret = (args: ReadonlyArray<string>): string | undefined =>
  args.some(
    (arg, at) =>
      /^-i?(?:name|path|wholename)$/.test(args[at - 1] ?? "") && canName(NodePath.basename(arg)),
  )
    ? HOLDS_SETTINGS
    : undefined;

/** Names of guarded files, to try a pattern on. */
const SAMPLES = [".env", ".env.local", ".env.production", "id_rsa", "id_ed25519", "server.key"];
/** Whether a pattern of file names can stand for a guarded one. */
function canName(pattern: string): boolean {
  const source = pattern
    .replace(/[.+^$()|\\]/g, "\\$&")
    .replace(/\*+/g, ".*")
    .replaceAll("?", ".")
    .replaceAll("[!", "[^");
  try {
    const isName = new RegExp(`^${source}$`, "i");
    return isGuarded(pattern) || SAMPLES.some((name) => isName.test(name));
  } catch {
    return true;
  }
}

/** `.env*`, `.e?v`: the shell fills in names that start with a dot only for a pattern that does. */
const maybeSettings = (name: string) => /^\.[^[*?]*[[*?]/.test(name) && canName(name);

/** Inline code that opens a guarded file to read it; `code` has its variables filled in. */
export function codeReadsSecret(code: string): string | undefined {
  const isGuardedText = (text: string) =>
    [...text.matchAll(/(['"`])([^'"`\n]+)\1/g)].some(([, , held]) =>
      isGuarded(NodePath.basename(held!)),
    );
  const reads = [
    ...code.matchAll(
      /(?<![\w])(?:open|fopen|file|file_get_contents|readfile|parse_ini_file|readFile(?:Sync)?|createReadStream|(?:File|IO)\.(?:read|open|readlines|foreach))\s*\(((?:[^()]|\([^()]*\))*)\)/g,
    ),
  ].some(([, told]) => isGuardedText(told!) && !/,\s*(?:mode\s*=\s*)?['"][wax]b?['"]/.test(told!));
  const asked = [...code.matchAll(/(['"`][^'"`\n]+['"`])\)*\.(?:read_text|read_bytes|open)\(/g)];
  return reads || asked.some(([, path]) => isGuardedText(path!)) ? HOLDS_SETTINGS : undefined;
}

export interface Searched {
  readonly glob?: unknown;
  readonly output_mode?: unknown;
}
/** What keeps a folder's own guarded files out of a search: lines of `.gitignore` up to its repository. */
function isIgnored(folder: string, name: string): boolean {
  for (let at = folder; ; at = NodePath.dirname(at)) {
    try {
      const lines = NodeFS.readFileSync(NodePath.join(at, ".gitignore"), "utf8").split("\n");
      if (lines.some((line) => matches(line.trim().replace(/^\/|\/$/g, ""), name))) return true;
    } catch {
      // none here
    }
    if (NodeFS.existsSync(NodePath.join(at, ".git")) || NodePath.dirname(at) === at) return false;
  }
}
const matches = (pattern: string, name: string) =>
  pattern !== "" &&
  !pattern.startsWith("#") &&
  NodePath.matchesGlob(name.replace(/^\./, "_"), pattern.replace(/^\./, "_"));

/** Why the chat's own search is refused: its `glob` can name a guarded file, or the folder holds one it would show. */
export function secretToSearch(
  folder: string,
  { glob, output_mode }: Searched,
): string | undefined {
  const globs = typeof glob === "string" ? glob.split(/[\s,]+(?![^{]*\})/).flatMap(braces) : [];
  const wanted = globs.filter((one) => one !== "" && !one.startsWith("!"));
  if (wanted.some((one) => canName(NodePath.basename(one)))) return SEARCHES_SETTINGS;
  if (wanted.length > 0 || output_mode !== "content") return undefined;
  const left = globs.map((one) => one.slice(1));
  let names: ReadonlyArray<string>;
  try {
    names = NodeFS.readdirSync(folder);
  } catch {
    return undefined;
  }
  return names.some(
    (name) =>
      isGuarded(name) &&
      !left.some((one) => matches(NodePath.basename(one), name)) &&
      !isIgnored(folder, name),
  )
    ? SEARCHES_SETTINGS
    : undefined;
}

/** The same for a tool of the chat that reads a file. */
export const secretToRead = (path: string, home: string): string | undefined =>
  readsSecretFile("cat", [], [path], home);
