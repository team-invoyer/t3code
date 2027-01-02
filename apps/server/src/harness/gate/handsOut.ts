// Programs that print a password, a key or a sign-in, and the files that hold them: no chat reads
// these, and nobody is asked. What a program reads for its own work is not looked at.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a command's text; no IO.
import * as NodePath from "node:path";

import { within } from "./shellText.ts";

export const HANDS_OUT =
  "Passwords, keys and sign-ins are not for a chat to read. Use what your session already has, such as its variables, or tell the owner what is missing.";
const HOLDS_SETTINGS =
  "That file holds passwords, so it is not printed. To see a setting that is none, ask for it by name: grep '^APP_ENV=' .env";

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
  const told = [
    ...args.filter((arg) => !arg.startsWith("-")),
    ...args.filter((arg) => arg.startsWith("-")),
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
/** They only look at names, change the file, which is judged on its own, or use it and show nothing. */
const SHOWS_NOTHING = new Set(
  "[ basename cd chmod chown dirname du echo find git ls mkdir printf readlink realpath rm rsync scp sftp ssh ssh-add ssh-copy-id ssh-keygen stat tee test touch trash".split(
    " ",
  ),
);
const COPIES = /^(?:cp|install|ln|mv|ditto)$/;

const SETTINGS_FILE =
  /^\.env(?!\.(?:example|sample|dist|template|tpl|testing|test|ci)$)(?:\.[\w.-]+)?$/i;
const KEY_FILE =
  /^id_(?:rsa|dsa|ecdsa|ed25519)$|\.(?:key|p12|pfx)$|^(?!.*(?:cert|chain|ca)).*\.pem$/i;
const PRINTS =
  /^(?:cat|tac|head|tail|less|more|bat|nl|strings|sed|awk|gawk|mawk|sort|uniq|cut|paste|fold|rev|od|xxd|hexdump|base64|base32|column|diff|jq|yq|pbcopy|open)$/;
const SEARCHES = /^(?:[ef]?grep|rg|ag|ugrep)$/;
/** `.env*`, `.e?v` */
const MAY_BE_SETTINGS = /^\.(?:e(?:n(?:v\.?)?)?)?[*?[]/;
const TAKES_PATTERN = /^(?:[ef]?grep|rg|ag|ugrep|sed|awk|gawk|mawk|jq|yq)$/;
/** The words that can be files: what a search looks for is none. */
export function namesFiles(tool: string, args: ReadonlyArray<string>): ReadonlyArray<string> {
  const words = args.filter((arg) => !arg.startsWith("-"));
  if (!TAKES_PATTERN.test(tool) || args.some((arg) => /^-[a-zA-Z]*[ef]$|^--regexp/.test(arg)))
    return words;
  const pattern = words.findIndex((word) => !/^\d+$/.test(word));
  return words.filter((_, at) => at !== pattern);
}

/** A setting's name that says it is a password or holds one. */
const SECRET_SETTING =
  /KEY|SECRET|PASS|PWD|TOKEN|CREDENTIAL|PRIVATE|SALT|AUTH|DSN|SID|(?:DATABASE|DB|REDIS|MONGO\w*|AMQP|MAILER)_UR[LI]/i;

/** A search for settings by their names, and for none that holds a password. */
function asksByName(args: ReadonlyArray<string>): boolean {
  if (args.some((arg) => /^-[a-zA-Z]*[vf]|^--(?:invert-match|file)/.test(arg))) return false;
  if (args.some((arg) => /^-[a-zA-Z]*[qclL]|^--(?:quiet|silent|count|files-with)/.test(arg)))
    return true;
  const at = args.findIndex((arg) => /^-[a-zA-Z]*e$|^--regexp$/.test(arg));
  const pattern = at >= 0 ? args[at + 1] : args.find((arg) => !arg.startsWith("-"));
  return (
    pattern !== undefined &&
    !SECRET_SETTING.test(pattern) &&
    pattern
      .replace(/^\^|[()\\]/g, "")
      .split("|")
      .every((name) => /^\^?[A-Z][A-Z0-9_]{2,}(?:=.*)?$/.test(name))
  );
}

/** Why what a program is told to read is not for a chat. `paths` are its words as places. */
export function readsSecretFile(
  tool: string,
  args: ReadonlyArray<string>,
  paths: ReadonlyArray<string | undefined>,
  home: string,
): string | undefined {
  // the last one is where a copy goes
  const read = COPIES.test(tool) ? paths.slice(0, -1) : paths;
  const named = read.filter((path) => path !== undefined);
  if (!SHOWS_NOTHING.has(tool) && named.some((path) => isSignInStore(path, home))) return HANDS_OUT;
  const names = named.map((path) => NodePath.basename(path));
  const prints = PRINTS.test(tool) || SEARCHES.test(tool);
  if (prints && names.some((name) => KEY_FILE.test(name))) return HANDS_OUT;
  return names.some((name) => SETTINGS_FILE.test(name) || MAY_BE_SETTINGS.test(name)) &&
    (PRINTS.test(tool) || (SEARCHES.test(tool) && !asksByName(args)))
    ? HOLDS_SETTINGS
    : undefined;
}

/** The same for a tool of the chat that reads a file. */
export const secretToRead = (path: string, home: string): string | undefined =>
  readsSecretFile("cat", [], [path], home);
