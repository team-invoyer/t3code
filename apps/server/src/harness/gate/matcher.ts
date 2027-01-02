import { CODE, codeReaches } from "./inlineCode.ts";
import { areOwn, jsonFields } from "./ticketBody.ts";
import { isCodeFolder, namesSecret, onlyLooks, readsDatabase } from "./looking.ts";
import {
  given,
  interpreted,
  isCut,
  MARK,
  marks,
  MAX_DEPTH,
  MAX_READS,
  MAX_TEXT,
  MAX_VALUE,
  optionsOf,
  plain,
  functionsIn,
  read,
  SHELLS,
  split,
  SPLIT_DOLLAR,
  type Simple,
} from "./shellText.ts";

// Which servers a shell command visibly reaches, and why a command must go to the owner even on a
// trusted host. A program that cannot be read is no hit: the owner is asked about what the text
// shows, not about what it may hide.

export interface GateHit {
  readonly tool: string;
  /** `null`: the tool reaches a server the text does not name; never equal to one the owner allowed. */
  readonly host: string | null;
  /** It only fetches from the server, so a trusted one is not asked about. */
  readonly reads?: true;
  /** Nothing is changed there and nothing sent, or it is the ticket itself: no question, trusted or not. */
  readonly free?: true;
  /** Inline code sends something there, which the words of the command do not show. */
  readonly sends?: true;
  /** What the server answers is run here. */
  readonly runs?: true;
  /** The address `git` is given; without one `host` is the short name of a remote. */
  readonly address?: string;
  /** `git` takes the remote its settings say, `origin` where they say none. */
  readonly byDefault?: true;
}

// `undefined`: local, no hit. `null`: a server that cannot be named. A string: that server.
type Reach = string | null | undefined;

const MAX_WRAPPED = 1024;
/** How many ways to fill in a command's variables are looked at. */
const MAX_FILLED = 256;
const WRAPPERS = [
  "sudo",
  "doas",
  "env",
  "nohup",
  "time",
  "exec",
  "command",
  "builtin",
  "nice",
  "ionice",
  "timeout",
  "gtimeout",
  "caffeinate",
  "xargs",
  "find",
  "stdbuf",
  "setsid",
  "watch",
  "sshpass",
  "npx",
  "bunx",
  "npm",
  "pnpm",
  "yarn",
  "php",
  "composer",
  "bundle",
  "arch",
  "flock",
  "parallel",
  "script",
  "unbuffer",
  "chronic",
  "strace",
  "dtruss",
  "torsocks",
  "noglob",
  "nocorrect",
  "coproc",
  "-",
];
const RUNNERS = ["npx", "bunx", "npm", "pnpm", "yarn", "composer", "bundle", "php"];
const INTERPRETERS = [
  "perl",
  "ruby",
  "node",
  "nodejs",
  "bun",
  "deno",
  "lua",
  "osascript",
  "awk",
  "gawk",
];
const CLOUD_TOOLS = [
  "aws",
  "gcloud",
  "az",
  "doctl",
  "heroku",
  "fly",
  "flyctl",
  "vercel",
  "netlify",
  "wrangler",
  "railway",
  "cap",
  "ansible",
  "ansible-playbook",
  "ansible-pull",
  "kubectl",
  "helm",
  "k9s",
];
const REMOTE_WORDS = [
  "ssh",
  "autossh",
  "scp",
  "sftp",
  "rsync",
  "mosh",
  "ssh-copy-id",
  "kubectl",
  "helm",
  "nc",
  "ncat",
  "telnet",
  "lftp",
  "forge",
  "envoy",
  "vapor",
  "terraform",
  "pulumi",
  "ansible",
  "ansible-playbook",
  "aws",
  "gcloud",
  "doctl",
  "heroku",
  "flyctl",
  "vercel",
  "netlify",
  "wrangler",
  "railway",
];
const GIT_REMOTE_COMMANDS = [
  "push",
  "send-pack",
  "http-push",
  "fetch",
  "fetch-pack",
  "pull",
  "clone",
  "ls-remote",
];
/** Options of git itself that take the word behind them, beside `-c` and `--config-env`. */
const GIT_OWN_VALUES = [
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--attr-source",
];
const GIT_VALUE_OPTIONS = [
  "-o",
  "--push-option",
  "--upload-pack",
  "--receive-pack",
  "--exec",
  "--repo",
  "-b",
  "--branch",
  "--depth",
  "-j",
  "--jobs",
  "--filter",
  "--server-option",
  "--template",
  "--reference",
  "--reference-if-able",
  "--separate-git-dir",
  "-c",
  "--config",
  "--origin",
  "--shallow-since",
  "--shallow-exclude",
];
export const SSH_VALUE_OPTIONS = "BbcDEeFIiJLlmOoPpQRSWw";
interface WebProgram {
  /** The letters that take a value. */
  readonly letters: string;
  /** The long options that take the word behind them. One that is missing here has its value judged. */
  readonly longs: RegExp;
  /** Options whose value stays on this Mac: a file, a time limit, the form of the answer. */
  readonly keeps: RegExp;
}
const WEB: Readonly<Record<"curl" | "wget" | "other", WebProgram>> = {
  curl: {
    letters: "AbcCdDeEFhHKmoPQrtTuUwxXyYz",
    longs:
      /^--(?:(?:proxy-)?(?:cacert|capath|cert|cert-type|ciphers|header|key|key-type|pass|user)|config|connect-timeout|connect-to|continue-at|cookie|cookie-jar|data(?:-ascii|-binary|-raw|-urlencode)?|doh-url|dump-header|form|form-string|interface|json|limit-rate|max-filesize|max-redirs|max-time|netrc-file|noproxy|oauth2-bearer|output|output-dir|preproxy|proto|proto-default|proto-redir|proxy|proxy1\.0|quote|range|rate|referer|request|request-target|resolve|retry|retry-delay|retry-max-time|socks4a?|socks5|socks5-hostname|speed-limit|speed-time|stderr|time-cond|tls-max|trace|trace-ascii|unix-socket|upload-file|url|url-query|user-agent|write-out)$/,
    keeps:
      /^(?:-[omwcD]|--(?:output|output-dir|max-time|connect-timeout|retry[\w-]*|write-out|cookie-jar|dump-header|cacert|capath|cert|key))$/,
  },
  wget: {
    letters: "aABDeiIloOPQRtTUwX",
    longs:
      /^--(?:accept|append-output|body-data|body-file|ca-certificate|connect-timeout|directory-prefix|domains|execute|header|input-file|level|limit-rate|load-cookies|method|output-document|output-file|password|post-data|post-file|read-timeout|referer|reject|save-cookies|timeout|tries|user|user-agent|wait)$/,
    keeps:
      /^(?:-[aoOPtTwQ]|--(?:append-output|output-document|output-file|directory-prefix|[\w-]*timeout|tries|wait|save-cookies|ca-certificate))$/,
  },
  other: {
    letters: "aAops",
    longs:
      /^--(?:auth|auth-type|cert|cert-key|output|print|proxy|raw|session|style|timeout|verify)$/,
    keeps: /^(?:-[ops]|--(?:output|timeout|print|style|cert|cert-key))$/,
  },
};
const POSTGRES_CLIENTS = [
  "psql",
  "pg_dump",
  "pg_dumpall",
  "pg_restore",
  "pg_isready",
  "pgbench",
  "pgcli",
  "createdb",
  "dropdb",
  "createuser",
  "dropuser",
  "vacuumdb",
  "reindexdb",
  "clusterdb",
];
const OTHER_CLIENTS = [
  "mysql",
  "mysqldump",
  "mysqladmin",
  "mysqlimport",
  "mysqlshow",
  "mysqlcheck",
  "mysqlpump",
  "mysqlsh",
  "mycli",
  "mariadb",
  "mariadb-dump",
  "mariadb-admin",
  "mariadb-import",
  "mariadb-show",
  "mariadb-check",
  "redis-cli",
  "redis-benchmark",
  "valkey-cli",
  "mongosh",
  "mongo",
  "mongodump",
  "mongorestore",
  "mongoexport",
  "mongoimport",
];
const DATABASE_VARIABLES = [
  "PGHOST",
  "PGHOSTADDR",
  "PGSERVICE",
  "MYSQL_HOST",
  "DB_HOST",
  "DB_URL",
  "DATABASE_URL",
  "REDIS_HOST",
  "REDIS_URL",
  "MONGODB_URI",
];
// Per tool: letters of options without a value, letters of options with a value. `-o` only with a safe key.
const SAFE_OPTIONS: ReadonlyArray<readonly [string, string, string]> = [
  ["ssh", "46qvTtnCx", "pli"],
  ["autossh", "46qvTtnCxf", "pliM"],
  ["ssh-copy-id", "nf", "pi"],
  ["scp", "346BCpqrv", "Pi"],
  ["sftp", "46Cqrv", "Pi"],
];
const SAFE_OPTION_KEYS = [
  "stricthostkeychecking",
  "batchmode",
  "connecttimeout",
  "serveraliveinterval",
  "serveralivecountmax",
  "loglevel",
  "connectionattempts",
  "identitiesonly",
  "port",
  "user",
];
/** How a program connects, or settings of git's own, which can hold an alias that is a push. */
const REDIRECT_VARIABLES =
  /^(?:RSYNC_RSH|RSYNC_CONNECT_PROG|GIT_SSH|GIT_SSH_COMMAND|GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS|GLOBAL|SYSTEM))$/;

/** What a database client takes from around it, past who it is and where it connects. */
const STEERS_CLIENT =
  /^(?!PG(?:HOST|HOSTADDR|PORT|USER|PASSWORD|DATABASE|CONNECT_TIMEOUT|SSLMODE)$|MYSQL_(?:PWD|HOST|DATABASE|USER|PASSWORD)$)(?:PG|PSQL|MYSQL|MARIADB|LIBMYSQL|\w*PAGER$|EDITOR$|HOME$|PATH$|LD_|DYLD_)/;

/** What git takes from around it: its settings, its helpers, where it looks for programs. */
const STEERS_GIT = /^(?:GIT_|XDG_|SSH_|LD_|DYLD_|HOME$|PATH$)|_proxy$/i;

interface Place {
  readonly unwrap: boolean;
  readonly strict: boolean;
  /** What it prints is run. */
  readonly ran: boolean;
  /** No variable of its words was filled in. */
  readonly literal: boolean;
  /** The words as the shell reads them: what it fills in itself differs from what it hands on. */
  readonly raw: ReadonlyArray<string>;
  /** What it reads, the same way: none of it, or `undefined` when that is not all written out. */
  readonly input: ReadonlyArray<string> | undefined;
}

const isDbClient = (word: string) =>
  POSTGRES_CLIENTS.includes(word) || OTHER_CLIENTS.includes(word);
const identifier = (c: string | undefined) => c !== undefined && /^[A-Za-z0-9_]$/.test(c);
const asciiLower = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());
const lastSegment = (word: string) => word.slice(word.lastIndexOf("/") + 1);
const splitOnce = (
  text: string,
  separator: string | RegExp,
): readonly [string, string] | undefined => {
  const at = typeof separator === "string" ? text.indexOf(separator) : text.search(separator);
  if (at < 0) return undefined;
  const width = typeof separator === "string" ? separator.length : 1;
  return [text.slice(0, at), text.slice(at + width)];
};
/** It runs the command that follows it. */
export const isWrapper = (word: string) => WRAPPERS.includes(asciiLower(lastSegment(word)));
const startsWithDash = (word: string) => word.startsWith("-");
const shortFlag = (word: string) => word.startsWith("-") && !word.startsWith("--");
const words = (text: string) => text.split(/\s+/u).filter((word) => word.length > 0);

/**
 * `known`: which of the text's own commands are judged elsewhere, and are no hit. `tickets`: the codes
 * of those the chat works for. `sendsOwn`: whether what is sent from a file or a variable, which the
 * text itself does not show, holds only the work's own fields.
 */
export function gateHits(
  command: string,
  known: (simple: Simple) => boolean = () => false,
  tickets: ReadonlyArray<string> = [],
  sendsOwn: () => boolean = () => false,
): Array<GateHit> {
  const reading: Reading = {
    values: new Map(),
    hits: [],
    reads: 0,
    text: 0,
    known,
    tickets,
    sendsOwn,
    asked: new Set(),
  };
  scan(command, 0, reading);
  return reading.hits;
}

/** What each variable is given in the command's own text; one that holds `$` is not known. */
type Values = Map<string, Set<string>>;

interface Reading {
  readonly values: Values;
  readonly hits: Array<GateHit>;
  reads: number;
  text: number;
  readonly known: (simple: Simple) => boolean;
  readonly tickets: ReadonlyArray<string>;
  readonly sendsOwn: () => boolean;
  /** The names that `read` and its like give a value the text does not show. */
  readonly asked: Set<string>;
}

/** Git then reads less, and nothing else: the word as it is written, never what the run makes of it. */
const READS_LESS = /^GIT_CONFIG_(?:GLOBAL|SYSTEM)=\/dev\/null$/;

/** `ran`: what the text prints is run. */
function scan(
  text: string,
  depth: number,
  reading: Reading,
  ran = false,
  /** The text stands in the command as it is: no variable is filled in. */
  literal = true,
  /** What runs the text hands its own input on, and that is not empty. */
  fed = false,
): void {
  const { values, hits } = reading;
  if ((reading.text += text.length) > MAX_TEXT) {
    // what is left unread can reach any server
    addHit(hits, { tool: "shell", host: null });
    return;
  }
  if (depth > MAX_DEPTH || ++reading.reads > MAX_READS) return;
  const functions = functionsIn(text);
  for (const { commands, subs } of read(text)) {
    // `$(which ssh)` is ssh
    const words = (raw: ReadonlyArray<string>) =>
      raw.map((word) =>
        word.replace(
          MARK,
          (_, index) =>
            /^\s*(?:which|command -v|type -p|echo)\s+([\w./-]+)\s*$/.exec(
              subs[Number(index)]!,
            )?.[1] ??
            // one that puts another's output together is no plain value
            (/\$\(|`|\b(?:echo|printf)\b(?:(?!\b(?:echo|printf)\b)[^|;$])*\$/.test(
              subs[Number(index)]!,
            )
              ? SUBSTITUTED + SUBSTITUTED
              : SUBSTITUTED),
        ),
      );
    for (const simple of commands) {
      remember(words(simple.words), values);
      const [tool = "", ...names] = split(simple.words).command;
      if (/^(?:read|mapfile|readarray|getopts|printf)$/.test(tool))
        for (const name of names) reading.asked.add(name);
    }
    const { outputs, names } = runs(commands);
    const around = feeds(functions, commands, fed);
    for (const simple of commands) {
      const targets = simple.redirects.map(({ target }) => target);
      const isRun = ran || outputs.has(simple);
      const { assigned, command } = split(simple.words);
      // `eval "$(curl …)"`, `$(curl …)`, `X=$(curl …); eval "$X"`
      const isCode =
        isRun ||
        runner(simple) !== undefined ||
        marks(command[0] ?? "").length > 0 ||
        assigned.some(({ name }) => names.has(name));
      const input = inputOf(simple, around.has(simple));
      // a substitution reads what its shell does, not what the command is given
      const isFed =
        around.has(simple) ||
        simple.from !== undefined ||
        (command.length === 0 && input?.length !== 0);
      for (const mark of [...simple.words, ...targets, ...simple.bodies].flatMap(marks))
        scan(subs[mark]!, depth + 1, reading, isCode, literal, isFed);
      for (const body of simple.bodies) scan(plain(body), depth + 1, reading, false, literal);
      for (const target of targets) {
        const connection = /^\/dev\/(tcp|udp)\/([^/]+)/.exec(plain(target));
        if (connection !== null)
          addHit(hits, { tool: connection[1]!, host: plainHost(connection[2]!) });
      }
      if (depth === 0 && !isRun && reading.known(simple)) continue;
      const harmless = simple.words.map((word) =>
        literal && READS_LESS.test(word) ? "GIT_CONFIG_NOSYSTEM=1" : word,
      );
      const written = harmless.map((word) => plain(word.replace(MARK, SUBSTITUTED))).join(" ");
      for (const raw of fill(words(harmless), values)) {
        const filled = raw.map(plain);
        run(
          filled,
          given(simple).map(plain),
          depth,
          {
            unwrap: true,
            strict: true,
            ran: isRun,
            literal: literal && filled.join(" ") === written,
            raw,
            input,
          },
          reading,
        );
      }
    }
  }
}

const readsFrom = ({ redirects }: Simple) => redirects.filter(({ op }) => /^<[>&]?$/.test(op));

/** What a command reads, as far as it is written out; `undefined` when some of it is not. */
function inputOf(simple: Simple, isFed: boolean): ReadonlyArray<string> | undefined {
  const files = readsFrom(simple);
  const texts = given(simple);
  if (files.length > 0)
    return simple.bodies.length === 0 && files.every(({ target }) => plain(target) === "/dev/null")
      ? []
      : undefined;
  if (simple.opens !== undefined) return undefined;
  return (isFed || simple.from !== undefined) && texts.length === 0 ? undefined : texts;
}

const OPENERS: Readonly<Record<string, RegExp>> = {
  done: /^(?:for|while|until|select)$/,
  fi: /^if$/,
  esac: /^case$/,
  "}": /^\{$/,
};
/** The commands that share an input with others: a block's, a function's, or what `exec` opened. */
function feeds(
  functions: ReadonlySet<string>,
  commands: ReadonlyArray<Simple>,
  fed: boolean,
): ReadonlySet<Simple> {
  if (fed) return new Set(commands);
  const found = new Set<Simple>();
  const takesIn = (simple: Simple) =>
    simple.opens !== undefined || simple.redirects.some(({ op }) => op.startsWith("<"))
      ? inputOf(simple, false)?.length !== 0
      : false;
  for (const [at, simple] of commands.entries()) {
    const [word] = simple.words;
    if (
      (simple.from !== undefined || takesIn(simple)) &&
      functions.has(split(simple.words).command[0] ?? "")
    )
      for (const each of commands) if (each.later) found.add(each);
    // the word behind `in` splits it, so what it reads is lost to the ones inside
    if (simple.from !== undefined && /^(?:case|select)$/.test(word ?? ""))
      for (const each of commands.slice(at)) found.add(each);
    if (!takesIn(simple)) continue;
    if (word === "exec") for (const each of commands.slice(at)) found.add(each);
    const opener = word === undefined ? undefined : OPENERS[word];
    if (word !== undefined && opener === undefined) continue;
    let depth = 1;
    for (let back = at - 1; back >= 0 && depth > 0; back--) {
      const inner = commands[back]!;
      if (opener === undefined && inner.subshells.length <= simple.subshells.length) break;
      found.add(inner);
      if (opener === undefined) continue;
      if (inner.words[0] === word) depth += 1;
      depth -= inner.words.slice(0, 3).filter((each) => opener.test(each)).length;
    }
  }
  return found;
}

/** The program that runs a text as code, and its arguments. */
function runner(simple: Simple) {
  const { command } = split(simple.words);
  const wrapped = isWrapper(command[0] ?? "");
  const at = command.findIndex(
    (word, index) =>
      (index === 0 || wrapped) &&
      /^(?:(?:ba|z|da|k|fi|c|tc)?sh|eval|source|\.|python[0-9.]*|node|nodejs|bun|deno|lua|ruby|perl|php|parallel|make|at|batch)$/i.test(
        lastSegment(plain(word)),
      ),
  );
  return at < 0
    ? undefined
    : {
        tool: asciiLower(lastSegment(plain(command[at]!))),
        args: command.slice(at + 1).map(plain),
      };
}

/** The commands whose output is run as code, and the variables that are. */
function runs(commands: ReadonlyArray<Simple>) {
  const outputs = new Set<Simple>();
  const files = new Set<string>();
  const names = new Set<string>();
  const uses = (simple: Simple) => {
    for (const word of [...simple.words, ...simple.redirects.map(({ target }) => target)])
      for (const [, , bare, braced] of word.matchAll(VARIABLE)) names.add(bare ?? braced!);
  };
  for (const simple of commands) {
    const program = plain(split(simple.words).command[0] ?? "");
    if (program.includes("/")) files.add(lastSegment(program));
    const run = runner(simple);
    if (run === undefined) continue;
    const { code, file } = interpreted(run.tool, run.args);
    if (file !== undefined) files.add(lastSegment(file));
    // `xargs sh -c` puts what it reads into the code
    if (
      /^(?:xargs|parallel|make|at|batch)$/.test(lastSegment(program)) ||
      (file === undefined && code.length === 0)
    )
      for (let from = simple.from; from !== undefined; from = from.from) {
        outputs.add(from);
        uses(from);
      }
    // `bash <(curl …)`
    if (simple.opens !== undefined)
      for (const inner of commands) if (inner.subshells.includes(simple.opens)) outputs.add(inner);
    uses(simple);
  }
  // `curl … | while read line; do eval "$line"; done`
  for (const simple of commands)
    if (
      split(simple.words).command.some(
        (word, at, [tool]) => tool === "read" && at > 0 && names.has(word),
      )
    )
      for (let from = simple.from; from !== undefined; from = from.from) outputs.add(from);
  // `curl -o x.sh …; sh x.sh`
  for (const simple of commands)
    if (
      [...simple.words.slice(1), ...simple.redirects.map(({ target }) => target)].some((word) =>
        files.has(lastSegment(plain(word))),
      ) &&
      runner(simple) === undefined
    )
      // `curl … | tee x.sh; sh x.sh`
      for (let from: Simple | undefined = simple; from !== undefined; from = from.from)
        outputs.add(from);
  return { outputs, names };
}

/** Stands for a substitution, whose text is judged on its own. */
const SUBSTITUTED = "$()";

const BREAK = "\u0001";
const VARIABLE = /([$\u0003])(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?:(:?[-?]|%)([^}]*))?\})/g;

/** The word lists a command stands for, by what its variables are given in the same text. */
function fill(raw: ReadonlyArray<string>, values: Values): Array<ReadonlyArray<string>> {
  const names = new Set(
    raw.flatMap((word) => [...word.matchAll(VARIABLE)].map((match) => match[2] ?? match[3]!)),
  );
  let ways: Array<ReadonlyMap<string, string>> = [new Map()];
  for (const name of names) {
    const held = [...(values.get(name) ?? [])];
    if (held.length > 0 && ways.length * held.length <= MAX_FILLED)
      ways = ways.flatMap((way) => held.map((value) => new Map(way).set(name, value)));
  }
  return ways.map((way) =>
    raw.flatMap((word) => {
      const text = word.replace(VARIABLE, (whole, dollar, bare, braced, operator, fallback) => {
        const value =
          way.get(bare ?? braced) ?? (/^:?-$/.test(operator ?? "") ? fallback : undefined);
        // the shell splits an unquoted value at its spaces
        return value === undefined
          ? whole
          : dollar === SPLIT_DOLLAR
            ? value.replace(/\s+/g, BREAK)
            : value;
      });
      return text.split(BREAK).flatMap((part) => (part === "" && word !== "" ? [] : [part]));
    }),
  );
}

/** Keeps what a command sets; a name read from elsewhere may hold anything. */
function remember(raw: ReadonlyArray<string>, values: Values): void {
  const keep = (name: string, value: string) =>
    values.set(
      name,
      (values.get(name) ?? new Set()).add(value.length > MAX_VALUE ? `$${name}` : value),
    );
  const { assigned, command } = split(raw);
  for (const { name, adds, value } of assigned)
    for (const filled of fill([value], values))
      keep(name, adds ? `$${name}` : filled.map(plain).join(" "));
  const [tool = "", ...args] = command;
  if (tool === "for" && args[1] === "in")
    for (const filled of fill(args.slice(2), values))
      for (const value of filled) keep(args[0]!, plain(value));
  if (["read", "mapfile", "readarray", "getopts", "unset", "printf"].includes(tool))
    for (const name of args) if (values.has(name)) keep(name, `$${name}`);
}

function run(
  all: ReadonlyArray<string>,
  inputs: ReadonlyArray<string>,
  depth: number,
  place: Place,
  reading: Reading,
): void {
  const { hits } = reading;
  const { assigned, command: rest } = split(all);
  const byVariable: Array<string | null> = [];
  for (const { name, value } of assigned) pushReach(byVariable, variableReach(name, value));
  const program = rest[0] ?? "";
  // this Mac's file system ignores case, so SSH runs ssh
  const tool = asciiLower(lastSegment(program));
  const args = rest.slice(1);
  const hosts: Array<string | null> = [];
  const proxyCommands: Array<string> = [];
  const isFed = place.input?.length !== 0;
  const again = (text: string, fed = isFed) =>
    scan(text, depth + 1, reading, place.ran, place.literal, fed);
  let reads = false;
  let free = false;
  let answers = false;
  /** The arguments as they stand, one for each of `args`. */
  const rawArgs = args.length === 0 ? [] : place.raw.slice(-args.length);
  let remote: Pick<GateHit, "address" | "byDefault"> | undefined;

  // `command -v ssh` only looks it up
  if (tool === "command" && /^-[vV]$/.test(args[0] ?? "")) return;
  if (isWrapper(program) && place.unwrap) {
    // `env -S` splits a string into a command line of its own
    const splitAt = tool === "env" ? args.findIndex((a) => /^(--split-string|-\w*S)/.test(a)) : -1;
    if (splitAt >= 0)
      again(
        args
          .slice(splitAt)
          .join(" ")
          .replace(/^(--split-string=?|-\w*?S)/, ""),
      );
    if (tool === "php" && place.strict) codeReach(tool, args, assigned, again, hits, inputs);
    const starts: Array<number> = [];
    for (let at = 0; at < args.length; at++) {
      if (
        tool !== "find" ||
        (at > 0 && ["-exec", "-execdir", "-ok", "-okdir"].includes(args[at - 1]!))
      ) {
        starts.push(at);
      }
    }
    const runner = RUNNERS.includes(tool);
    for (const at of starts.slice(0, MAX_WRAPPED)) {
      const strict =
        !runner ||
        args.slice(0, at).every(startsWithDash) ||
        (at > 0 && ["exec", "dlx", "x", "--"].includes(args[at - 1]!));
      // `xargs` and `find` put words behind it that are not written here
      const input = ["xargs", "find", "parallel", "coproc"].includes(tool)
        ? undefined
        : place.input;
      const raw = ["xargs", "find", "parallel"].includes(tool)
        ? [...rawArgs.slice(at), SUBSTITUTED]
        : rawArgs.slice(at);
      run(args.slice(at), inputs, depth, { ...place, unwrap: false, strict, raw, input }, reading);
    }
  } else if (SHELLS.includes(tool) || tool === "su") {
    const short = (a: string, letter: string) => shortFlag(a) && a.includes(letter);
    const flag = args.findIndex((a) => a === "--command" || short(a, "c"));
    const afterFlag = flag < 0 ? [] : args.slice(flag + 1).filter((a) => !startsWithDash(a));
    const attached = args
      .filter((a) => a.startsWith("--command="))
      .map((a) => a.slice("--command=".length));
    const { code, file } = interpreted(tool, args);
    const reads = code.length === 0 && file === undefined;
    // options and their values may stand between `-c` and the script
    for (const script of [...afterFlag.slice(0, 4), ...attached, ...(reads ? inputs : [])])
      // what it runs is what it reads: nothing else is left for the commands in it
      again(script, reads ? place.input?.some(isOpen) !== false : isFed);
    if (flag < 0 && file !== undefined && place.strict) codeReach(tool, [], assigned, again, hits);
  } else if (tool === "eval") {
    again(args.join(" "));
  } else if (tool === "trap") {
    const action = args.find((a) => !startsWithDash(a));
    if (action !== undefined) again(action);
  } else if (["ssh", "autossh", "ssh-copy-id", "mosh", "scp", "sftp"].includes(tool)) {
    const valueFlags =
      tool === "ssh"
        ? SSH_VALUE_OPTIONS
        : tool === "autossh"
          ? "BbcDEeFIiJLlMmOoPpQRSWw"
          : tool === "ssh-copy-id"
            ? "iopFt"
            : tool === "mosh"
              ? "p"
              : tool === "scp"
                ? "cDFiJloPSX"
                : "BbcDFiJloPRSsX";
    const [positional, values] = options(args, valueFlags);
    if (tool === "scp") {
      hosts.push(...positional.filter(isRemote).map((a) => remoteHost(a, true)));
    } else if (positional[0] !== undefined) {
      const host = remoteHost(positional[0], tool === "sftp");
      hosts.push(host);
      if (host !== null && isLocal(host)) again(positional.slice(1).join(" "));
    }
    if (hosts.length === 0 || !remoteOptionsSafe(tool, args)) hosts.push(null);
    free =
      hosts.length === 1 &&
      hosts[0] !== null &&
      place.raw.length === all.length &&
      !place.ran &&
      onlyReadsThere(tool, rawArgs, place.input, valueFlags);
    for (const [flag, value] of values) {
      const split = splitOnce(value, /[= ]/);
      const [key, setting] = split ?? [value, ""];
      let jumps: string;
      if (flag === "J") jumps = value;
      else if (flag === "o" && asciiLower(key) === "proxyjump") jumps = setting.trim();
      else if (flag === "o" && asciiLower(key) === "proxycommand") {
        proxyCommands.push(setting);
        continue;
      } else continue;
      if (asciiLower(jumps) !== "none")
        hosts.push(...jumps.split(",").map((jump) => remoteHost(jump, true)));
    }
  } else if (tool === "rsync") {
    let isPattern = false;
    let remoteShellNext = false;
    for (const arg of args) {
      if (remoteShellNext) {
        remoteShellNext = false;
        if (!remoteShellSafe(arg)) hosts.push(null);
        continue;
      }
      const wasPattern = isPattern;
      if (!wasPattern && !startsWithDash(arg) && isRemote(arg)) hosts.push(remoteHost(arg, true));
      // the value of a filter option is a pattern, never a remote side
      isPattern = ["--exclude", "--include", "--filter", "-f"].includes(arg);
      // `-e` / `--rsh` name the program that reaches the server: only plain ssh with safe options is read
      if (arg.startsWith("--rsh=")) {
        if (!remoteShellSafe(arg.slice("--rsh=".length))) hosts.push(null);
      } else if (arg === "--rsh") {
        remoteShellNext = true;
      } else if (shortFlag(arg) && arg.includes("e")) {
        const value = arg.slice(arg.indexOf("e") + 1);
        if (value === "") remoteShellNext = true;
        else if (!remoteShellSafe(value)) hosts.push(null);
      }
    }
    free =
      hosts.length === 1 &&
      hosts[0] !== null &&
      place.raw.length === all.length &&
      !place.ran &&
      fetches(rawArgs);
  } else if (["forge", "envoy", "dep", "vapor"].includes(tool)) {
    hosts.push(null);
  } else if (tool === "git" && place.strict) {
    const sets = [...reading.values.keys(), ...reading.asked];
    const git = gitReach(
      args,
      hosts,
      assigned.length > 0 || sets.some((name) => STEERS_GIT.test(name)),
    );
    reads = git.reads;
    free = git.free === true;
    remote = git.remote;
  } else if (/^(?:docker(?:-compose)?|podman)$/.test(tool) && place.strict) {
    dockerReach(args, hosts);
  } else if (["curl", "wget", "http", "https", "xh", "xhs"].includes(tool) && place.strict) {
    const web = webReach(tool, args, { ...place, ...reading });
    hosts.push(...web.hosts);
    reads = web.reads;
    // a proxy reads along, and curl's own settings can add what it does
    free = web.free && ![...reading.values.keys()].some((name) => /_proxy$|^CURL_/i.test(name));
    answers = place.ran;
  } else if (["nc", "ncat", "netcat", "telnet", "ftp", "lftp"].includes(tool) && place.strict) {
    hosts.push(...rawNetwork(tool, args));
  } else if (tool === "open" && place.strict) {
    reads = true;
    for (const arg of args)
      if (arg.includes("://") && carriesSecret(arg)) pushReach(hosts, webHost(arg));
  } else if ((tool === "terraform" || tool === "tofu") && place.strict) {
    const sub = args.find((a) => !startsWithDash(a));
    if (sub !== undefined && ["apply", "destroy", "import"].includes(sub)) hosts.push(null);
  } else if (tool === "pulumi" && place.strict) {
    const sub = args.find((a) => !startsWithDash(a));
    if (sub !== undefined && ["up", "destroy", "refresh", "import", "cancel"].includes(sub))
      hosts.push(null);
  } else if (CLOUD_TOOLS.includes(tool) && place.strict) {
    if (!onlyPrintsInformation(args)) hosts.push(null);
  } else if (isDbClient(tool)) {
    // the client uses the last server named; any one that is not local makes the command a hit
    byVariable.push(...databaseReach(tool, args));
    if (byVariable.length > 0) hosts.push(byVariable.pop()!);
    byVariable.length = 0;
    free =
      !place.ran &&
      place.input?.every((text) => !isOpen(text)) === true &&
      place.raw.length === all.length &&
      readsDatabase(tool, args, inputs) &&
      // the address may come from a variable, in quotes; an address is one word without them too
      !rawArgs.some((arg) => {
        // any other one could be a secret that goes out as a name
        const name = /^(?:-p\$\{?(\w+)|[$\u0003]\{?(\w*(?:URL|URI|DSN)))\}?$/
          .exec(arg)
          ?.slice(1)
          .find((one) => one !== undefined);
        return isOpen(arg) && (name === undefined || reading.asked.has(name));
      }) &&
      !rawArgs.some(
        (arg, at) =>
          isOpen(arg) && /^-\w*[ec]$|^--(?:execute|command)$/.test(rawArgs[at - 1] ?? ""),
      ) &&
      ![...reading.values.keys()].some((name) => STEERS_CLIENT.test(name));
  } else if (place.strict && runsScript(tool, program)) {
    // a script or an interpreter: only what the line itself shows is judged
    codeReach(tool, args, assigned, again, hits, inputs);
  }

  for (const host of hosts)
    addHit(hits, {
      tool,
      host,
      ...(reads ? { reads } : {}),
      ...(free ? { free } : {}),
      ...(answers ? { runs: true as const } : {}),
      ...remote,
    });
  // a database variable set for anything but a client: what runs behind it is not read here
  for (const host of byVariable) addHit(hits, { tool: "env", host });
  for (const proxy of proxyCommands) again(proxy);
}

function addHit(hits: Array<GateHit>, hit: GateHit) {
  if (hit.host !== null && isLocal(hit.host)) return;
  // one entry stands for all that reach this server with this tool, so it is what the worst of them is
  const at = hits.findIndex(
    (known) =>
      known.tool === hit.tool &&
      known.host === hit.host &&
      known.address === hit.address &&
      known.byDefault === hit.byDefault,
  );
  const known = hits[at];
  if (known === undefined) {
    hits.push(hit);
    return;
  }
  const { reads, free, sends, runs, ...same } = { ...known, ...hit };
  hits[at] = {
    ...same,
    ...(known.reads && hit.reads ? { reads } : {}),
    ...(known.free && hit.free ? { free } : {}),
    ...(sends ? { sends } : {}),
    ...(runs ? { runs } : {}),
  };
}

/** The run still puts something in that the text does not show. */
const isOpen = (word: string) => /[$\u0000\u0003]/.test(word);

/** `ssh host '…'` with a line that only looks, or a copy from the server to here. */
function onlyReadsThere(
  tool: string,
  raw: ReadonlyArray<string>,
  input: ReadonlyArray<string> | undefined,
  valueFlags: string,
): boolean {
  const [[host = "", ...rest]] = options(raw, valueFlags);
  // `-l "$X"` goes out as the name it signs in with
  if (raw.slice(0, tool === "scp" ? -1 : raw.indexOf(host)).some(isOpen)) return false;
  if (tool === "scp") {
    const from = [host, ...rest.slice(0, -1)];
    return (
      rest.length > 0 &&
      !isRemote(rest.at(-1)!) &&
      from.every((one) => !isOpen(one) && isRemote(one) && bringsNoSecret(one))
    );
  }
  if (tool !== "ssh") return false;
  // `ssh host -p 22 uptime`: what follows the host may still be its option
  if (rest[0]?.startsWith("-")) return false;
  const at = raw.indexOf(host);
  const line = raw.slice(at + 1);
  const own = optionsOf(raw.slice(0, Math.max(at, 0)), valueFlags);
  const isClosed = input?.length === 0 || own.some(({ option }) => option === "-n");
  if (line.some((word) => isOpen(word)) || line[0]?.startsWith("-")) return false;
  // what goes in would stay there: `tar c . | ssh host cat`
  if (line.length > 0) return isClosed && onlyLooks(line.map(plain).join(" "));
  return input?.length === 1 && !isOpen(input[0]!) && onlyLooks(plain(input[0]!));
}

/** An rsync that brings files from a server and takes none away there. */
function fetches(raw: ReadonlyArray<string>): boolean {
  const named: Array<string> = [];
  for (let at = 0; at < raw.length; at++) {
    const arg = raw[at]!;
    if (isOpen(arg) && at < raw.length - 1) return false;
    if (
      /^(?:-[avzhrltpogDPnciqxHAXSuL]*e|--rsh|--exclude|--include|--bwlimit|--timeout)$/.test(arg)
    )
      at += 1;
    else if (!arg.startsWith("-")) named.push(arg);
    else if (
      !/^(?:-[avzhrltpogDPnciqxHAXSuL]+|--(?:progress|stats|dry-run|archive|compress|verbose|partial|human-readable|itemize-changes|delete|ignore-existing)|--(?:exclude|include|info|rsh|bwlimit|timeout)=.*)$/s.test(
        arg,
      )
    )
      return false;
  }
  return (
    named.length > 1 &&
    !isRemote(named.at(-1)!) &&
    named.slice(0, -1).every((one) => isRemote(one) && bringsNoSecret(one))
  );
}

const PLAIN_FILE =
  /\w\.(?:log|txt|csv|tsv|json|xml|sql|sqlite|gz|tgz|zip|tar|bz2|xz|php|[cm]?[jt]sx?|vue|css|scss|html?|tpl|twig|png|jpe?g|gif|webp|svg|ico|pdf|docx?|xlsx?)$/i;
/** One file, or a folder that is not the whole application with its settings. */
const bringsNoSecret = (from: string) => {
  const path = from.slice(from.indexOf(":") + 1);
  return (
    !namesSecret(from) && (isCodeFolder(path) || (PLAIN_FILE.test(path) && !/[*?[]/.test(path)))
  );
};

function pushReach(into: Array<string | null>, reach: Reach) {
  if (reach !== undefined) into.push(reach);
}

function safeOption(setting: string): boolean {
  const key = asciiLower(setting.trim().split(/[= \t]/)[0] ?? "");
  return SAFE_OPTION_KEYS.includes(key);
}

/** Reads a remote tool's options the way OpenSSH does: the command starts at the first word after the host. */
function remoteOptionsSafe(tool: string, args: ReadonlyArray<string>): boolean {
  const safe = SAFE_OPTIONS.find(([name]) => name === tool);
  if (safe === undefined) return args.every((arg) => !startsWithDash(arg));
  const [, plain, valued] = safe;
  const readsCommand = tool.includes("ssh") && tool !== "ssh-copy-id";
  let i = 0;
  let hostSeen = false;
  while (i < args.length) {
    const arg = args[i]!;
    i += 1;
    if (arg === "--") return true;
    if (arg.length < 2 || !arg.startsWith("-")) {
      if (readsCommand) {
        if (hostSeen) return true;
        hostSeen = true;
      }
      continue;
    }
    const cluster = Array.from(arg.slice(1));
    for (let at = 0; at < cluster.length; at++) {
      const flag = cluster[at]!;
      const attached = cluster.slice(at + 1).join("");
      if (flag === "o") {
        const setting = attached === "" ? (args[i] ?? "") : attached;
        if (attached === "") i += 1;
        if (!safeOption(setting)) return false;
        break;
      } else if (valued.includes(flag)) {
        if (attached === "") i += 1;
        break;
      } else if (!plain.includes(flag)) {
        return false;
      }
    }
  }
  return true;
}

/** The value of rsync's `-e`: plain `ssh`, with options from the safe list only. */
function remoteShellSafe(value: string): boolean {
  const parts = words(value);
  return parts[0] === "ssh" && remoteOptionsSafe("ssh", parts.slice(1));
}

/** This Mac is not a server. */
export const isLocal = (host: string) =>
  /^(localhost|.+\.(localhost|test)|127(\.\d{1,3}){3}|0\.0\.0\.0|::1?)$/i.test(host);

function reach(value: string): Reach {
  const split = splitOnce(value, "://");
  if (split !== undefined) {
    const rest = split[1];
    const authority = rest.split(/[/?]/)[0] ?? "";
    if (authority.slice(authority.lastIndexOf("@") + 1) === "") {
      // an address without a host is local, unless a parameter names one
      return rest.includes("host=") ? null : undefined;
    }
    const host = remoteHost(value, true);
    return host !== null && isLocal(host) ? undefined : host;
  }
  // a path is a local socket
  const local = value === "" || value.startsWith("/") || isLocal(value);
  return local ? undefined : plainHost(value);
}

function variableReach(name: string, value: string): Reach {
  if (name === "PGSERVICE" || name === "DOCKER_CONTEXT") return null;
  if (REDIRECT_VARIABLES.test(name)) return null;
  if (DATABASE_VARIABLES.includes(name) || name === "DOCKER_HOST") return reach(value);
  return undefined;
}

/** Only a flag in the first place counts: one that is another option's value does not make the command harmless. */
const onlyPrintsInformation = (args: ReadonlyArray<string>) =>
  args[0] !== undefined && ["--version", "-V", "--help", "-?"].includes(args[0]);

const CODE_HOST =
  /(?:\bhost(?:addr|name)?\b['"]?\s*(?:=>?|:|,)\s*['"]?|['"\s]-h['"]?[\s,]*['"]?|:\/\/(?:[^\s/@'"]*@)?)([^\s'",;:/?)]+)/gi;

/** What a script's variables and inline code name: a tool that reaches a server, or a database's host. */
function codeReach(
  tool: string,
  args: ReadonlyArray<string>,
  assigned: ReadonlyArray<{ readonly value: string }>,
  again: (text: string) => void,
  hits: Array<GateHit>,
  inputs: ReadonlyArray<string> = [],
): void {
  for (const { value } of assigned) again(value);
  if (CODE.test(tool)) {
    const { code, file } = interpreted(tool, args);
    for (const text of code.length > 0 || file !== undefined ? code : inputs)
      for (const reached of codeReaches(text)) addHit(hits, { tool, ...reached });
  }
  const awk = tool === "awk" || tool === "gawk";
  for (const code of awk ? args : interpreted(tool, args).code) {
    const named = code
      .split(/[^A-Za-z0-9_.-]/)
      .map((word) => asciiLower(word.replace(/^[.-]+|(?<![.-])[.-]+$/g, "")));
    const remote = named.find((word) => REMOTE_WORDS.includes(word));
    if (remote !== undefined) addHit(hits, { tool: remote, host: null });
    const client = named.find(isDbClient);
    if (client !== undefined)
      for (const [, host] of code.matchAll(CODE_HOST))
        addHit(hits, { tool: client, host: plainHost(host!) });
  }
}

function runsScript(tool: string, program: string): boolean {
  return (
    INTERPRETERS.includes(tool) ||
    tool.startsWith("python") ||
    tool === "source" ||
    tool === "." ||
    program.startsWith(".") ||
    program.startsWith("~")
  );
}

/**
 * The servers `git` reaches by itself: push, fetch, pull, clone, ls-remote, and settings that change
 * how it connects. The result says whether it only reads from them, and how the command names them.
 */
function gitReach(
  args: ReadonlyArray<string>,
  hosts: Array<string | null>,
  /** Variables are set that it may obey. */
  isSteered: boolean,
): {
  readonly reads: boolean;
  readonly free?: boolean;
  readonly remote?: Pick<GateHit, "address" | "byDefault">;
} {
  // an alias may be a push, or a shell command, and an included file may hold one
  const connects = (setting: string) =>
    /core\.sshcommand|core\.gitproxy|\.(?:upload|receive)pack|(?:^|=)alias\.|^(?:--config-env=)?include(?:if)?\./.test(
      asciiLower(setting),
    );
  let at = 0;
  let subcommand: string | undefined;
  while (at < args.length) {
    const arg = args[at]!;
    at += 1;
    if (arg === "-c" || arg === "--config-env") {
      if (args[at] !== undefined && connects(args[at]!)) hosts.push(null);
      at += 1;
    } else if (GIT_OWN_VALUES.includes(arg)) {
      at += 1;
    } else if (arg.startsWith("--config-env=") && connects(arg)) {
      hosts.push(null);
    } else if (startsWithDash(arg)) {
      // an option of git itself
    } else {
      subcommand = arg;
      break;
    }
  }
  // they push too, each in its own way
  if (/^(?:subtree|lfs)$/.test(subcommand ?? "") && args.slice(at).includes("push"))
    hosts.push(null);
  if (subcommand === undefined || !GIT_REMOTE_COMMANDS.includes(subcommand))
    return { reads: false };
  const rest = args.slice(at);
  // the other side runs the program it is told to
  const reads =
    ["fetch", "pull", "ls-remote"].includes(subcommand) &&
    !rest.some((arg) => isCut(arg, "--upload-pack", "--exec"));
  if (rest.some((arg) => /^--(?:all|multiple|mirror|repo(?:=.*)?)$/s.test(arg))) {
    hosts.push(null);
    return { reads };
  }
  let repository: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (GIT_VALUE_OPTIONS.includes(arg)) i += 1;
    else if (!startsWithDash(arg)) {
      repository = arg;
      break;
    }
  }
  // an address can carry something along
  const plain = { reads: reads && !carriesSecret(repository ?? "") };
  if (repository === undefined) {
    if (subcommand !== "clone") hosts.push("origin");
    return { ...plain, remote: { byDefault: true } };
  }
  if (repository.includes("://")) {
    pushReach(hosts, reach(repository));
  } else if (/^[/.~]/.test(repository)) {
    // a local path
  } else if (isRemote(repository)) {
    const host = remoteHost(repository, true);
    if (!(host !== null && isLocal(host))) hosts.push(host);
  } else {
    hosts.push(plainHost(repository));
    return plain;
  }
  const words = clonesPlainly(rest);
  const free =
    subcommand === "clone" &&
    at === 1 &&
    !isSteered &&
    words?.[0] === repository &&
    words.length < 3 &&
    /^(?:(?:https|ssh):\/\/|[\w.-]+@[\w.-]+:(?!:))/.test(repository) &&
    !/[$\s]/.test(repository);
  return { ...plain, free, remote: { address: repository } };
}

/** What a clone is given beside its options, when it has none that could run a program of its own. */
function clonesPlainly(rest: ReadonlyArray<string>): ReadonlyArray<string> | undefined {
  const words: Array<string> = [];
  for (let at = 0; at < rest.length; at++) {
    const arg = rest[at]!;
    if (/^(?:-b|-o|--(?:branch|depth|origin))$/.test(arg)) at += 1;
    else if (!startsWithDash(arg)) words.push(arg);
    else if (
      !/^(?:-[qvn]+|--(?:quiet|verbose|progress|(?:no-)?single-branch|no-tags|no-checkout)|--(?:branch|depth|origin)=.*)$/s.test(
        arg,
      )
    )
      return undefined;
  }
  return words;
}

/** `docker -H ssh://…`, `--host`, `--context` and `docker context use` name another server. */
function dockerReach(args: ReadonlyArray<string>, hosts: Array<string | null>): void {
  const given = optionsOf(args, "Hcl", (long) =>
    /^--(?:host|context|connection|url|config|log-level|identity|tls(?:cacert|cert|key))$/.test(
      long,
    ),
  );
  // behind the first word the options are the command's own
  const first = given.findIndex(({ option }) => option === "");
  for (const { option, value } of given.slice(0, first < 0 ? undefined : first)) {
    if (/^(?:-H|--host|--url)$/.test(option)) pushReach(hosts, reach(value));
    else if (/^(?:-c|--context|--connection)$/.test(option)) hosts.push(null);
  }
  if (given[first]?.value === "context" && given[first + 1]?.value === "use") hosts.push(null);
}

function webHost(arg: string): Reach {
  const rest = splitOnce(arg, "://")?.[1] ?? arg;
  const authority = rest.split(/[/?#]/)[0] ?? "";
  const host = remoteHost(authority, true);
  return host !== null && isLocal(host) ? undefined : host;
}

function looksLikeAddress(arg: string): boolean {
  const authority = arg.split(/[/?#]/)[0] ?? "";
  return (
    arg.includes("://") ||
    (!startsWithDash(arg) &&
      authority !== "" &&
      /^[A-Za-z0-9.\-_:[\]@]+$/.test(authority) &&
      (/[.:]/.test(authority) || asciiLower(authority) === "localhost"))
  );
}

/** It names a variable that by its name holds a secret: `$GITHUB_TOKEN`, `${dbPassword}`. */
const holdsSecret = (text: string) =>
  [...text.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some(([, name]) =>
    /token|secret|passw|passphrase|credential|(?:^|_)(?:api|access|private)?(?:key|pass)s?\d*(?:_|$)/i.test(
      name!.replace(/([a-z])([A-Z])/g, "$1_$2"),
    ),
  );

/** An address that carries a command's output or a secret. */
const carriesSecret = (address: string) => address.includes(SUBSTITUTED) || holdsSecret(address);

/** `host:$PORT` is that host, when the line gives the name no value that only the run knows. */
const OPEN_PORT = /:\$\{?((?=\w*port)\w+)\}?$/i;
/** The servers an address leads to; `null` stands for one that only the run knows. */
function ledBy(address: string, asked: ReadonlySet<string>): Array<Reach> {
  const authority = (splitOnce(address, "://")?.[1] ?? address).split(/[/?#]/)[0]!;
  const port = OPEN_PORT.exec(authority)?.[1];
  const known =
    port === undefined || asked.has(port) ? authority : authority.replace(OPEN_PORT, "");
  return known.includes("$") ? [webHost(address), null] : [webHost(address)];
}

/**
 * curl, wget and HTTPie read freely from a server that is written out. A request that sends data, one
 * whose answer is run, one that carries a command's output or a secret in its address, and one whose
 * server cannot be worked out are hits.
 */
function webReach(
  tool: string,
  args: ReadonlyArray<string>,
  around: Pick<Place, "ran" | "input" | "raw" | "unwrap"> &
    Pick<Reading, "tickets" | "values" | "asked" | "sendsOwn">,
): {
  readonly hosts: Array<string | null>;
  readonly reads: boolean;
  readonly free: boolean;
} {
  const { ran, tickets, values, asked } = around;
  const program = tool === "curl" || tool === "wget" ? tool : "other";
  const { letters, longs, keeps } = WEB[program];
  const httpie = program === "other";
  const given = optionsOf(
    // wget has options of two letters: `-nv`
    program === "wget" ? args.map((arg) => arg.replace(/^(-[a-zA-Z]*?)n[vcdHp]/, "$1v")) : args,
    letters,
    (long) => longs.test(long),
  );
  /** Whether it is one of these. wget and HTTPie take a long one cut short as well. */
  const isOne = (option: string, ...names: ReadonlyArray<string>) =>
    names.includes(option) || (program !== "curl" && isCut(option, ...names));
  const sends = (method: string) => !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  let writes = false;
  let unknown = false;
  const addresses: Array<string> = [];
  /** Servers that it goes through. */
  const through = [...values].flatMap(([name, held]) =>
    /^(?:https?|all)_proxy$/i.test(name) ? [...held].filter((value) => value !== "") : [],
  );
  const address = (word: string) => {
    // `$BASE/x`; `localhost:$PORT/x` names its host all the same
    const named = word.replace(/^[\w.-]+:\$\{?(?=\w*port)\w+\}?(?=\/|$)/i, "");
    if (/^[^/]*\$/.test(named) && !word.includes("://")) unknown = true;
    else if (word !== "") addresses.push(word);
  };
  for (const { option, value } of given) {
    if (option === "") {
      if (!httpie) address(value);
      else if (/^[A-Z]+$/.test(value)) writes ||= sends(value);
      else if (value.includes("://")) address(value);
      // `name=value`, `name:=1`, `name@file`, `Header:@file`
      else if (/^[^/?.]+=(?!=)|@/.test(value)) writes = true;
      // what follows the address as `Name:value` is a header
      else if (addresses.length > 0 && /^[\w-]+:/.test(value)) continue;
      else if (looksLikeAddress(value) || /^[^/]*\$/.test(value)) address(value);
    } else if (isOne(option, "-X", "--request", "--method")) writes ||= sends(value);
    else if (
      (program === "curl" &&
        /^(?:-[dFTQ]|--(?:data|form|json|upload-file|url-query|quote))/.test(option)) ||
      isOne(option, "--post-data", "--post-file", "--body-data", "--body-file", "--raw")
    )
      writes = true;
    else if (program === "curl" ? /^(?:-K|--config)$/.test(option) : isOne(option, "--input-file"))
      unknown = true;
    else if (program === "wget" && option === "-i") unknown = true;
    // a line of its settings can be any option
    else if (program === "wget" && (option === "-e" || isOne(option, "--execute", "--config")))
      unknown = writes = true;
    else if (option === "--url") address(value);
    else if (/^(?:-x|--(?:proxy|preproxy|proxy1\.0|socks.*|doh-url))$/.test(option))
      through.push(value.replace(/^\w+=/, ""));
    else if (/^--(?:connect-to|resolve)$/.test(option))
      through.push(value.split(":").slice(2).join(":"));
  }
  // it sends what it reads
  if (httpie && addresses.length > 0 && around.input?.length !== 0)
    writes ||= !args.includes("--ignore-stdin");
  const isHeader = (option: string) => /^(?:-H|--(?:proxy-)?header)$/.test(option);
  const reads = !writes && !ran;
  // a command's output goes along in a header, a cookie or a name as well as in the address
  const carries = given.some(
    ({ option, value }) =>
      (value.includes(SUBSTITUTED) && !keeps.test(option)) ||
      (value.startsWith("@") && isHeader(option)) ||
      // it builds the address, or anything else, from a file
      /^--(?:expand-|variable$)/.test(option),
  );
  if (addresses.length === 0) return { hosts: unknown || writes ? [null] : [], reads, free: false };
  const hosts: Array<string | null> = unknown ? [null] : [];
  for (const each of addresses)
    for (const host of ledBy(each, asked))
      if (!reads || host === null || carries || holdsSecret(each)) pushReach(hosts, host);
  if (!reads || carries)
    for (const each of through) if (each !== "") pushReach(hosts, webHost(each));
  return {
    hosts,
    reads,
    free:
      !ran &&
      !unknown &&
      tool === "curl" &&
      isTicket(given, writes, tickets, () => around.unwrap && around.sendsOwn()),
  };
}

const INVOYER = "https://invoyer.cloud/api/";
const TICKET = /^tasks\/[A-Za-z][A-Za-z0-9]*-\d+(?:-\d+)?$/;
/** The options of curl that are understood where a ticket is written: these, and those with a value. */
const CURL_FLAGS =
  /^(?:-[sSfigvL]|--(?:silent|show-error|fail|fail-with-body|include|globoff|compressed))$/;
const CURL_VALUED =
  /^(?:-[mowHdX]|--(?:max-time|connect-timeout|retry|output|write-out|header|data|data-binary|data-raw|json|request))$/;

/** A header can turn a change into a delete: `X-HTTP-Method-Override`. */
const PLAIN_HEADER = /^(?:authorization|accept|accept-language|content-type|user-agent)\s*:/i;

export const IS_JSON = /^content-type\s*:\s*application\/json\b/i;
/** What curl is told to send as its body, and the addresses it is given. */
export function webParts(args: ReadonlyArray<string>) {
  const given = optionsOf(args, WEB.curl.letters, (long) => WEB.curl.longs.test(long));
  const valuesOf = (names: RegExp) =>
    given.flatMap(({ option, value }) => (names.test(option) ? [value] : []));
  return {
    bodies: valuesOf(/^(?:-d|--(?:data(?:-binary|-raw)?|json))$/),
    addresses: valuesOf(/^(?:--url)?$/),
  };
}

/** A look at Invoyer, or a change of the chat's own ticket there. Every word of it is understood. */
function isTicket(
  given: ReadonlyArray<{ readonly option: string; readonly value: string }>,
  writes: boolean,
  tickets: ReadonlyArray<string>,
  sendsOwn: () => boolean,
): boolean {
  const paths = given.flatMap(({ option, value }) =>
    option !== "" ? [] : [value.startsWith(INVOYER) ? value.slice(INVOYER.length) : undefined],
  );
  if (
    paths.length === 0 ||
    paths.some((path) => path === undefined || /\.\.|[$\\@{[]/.test(path)) ||
    given.some(
      ({ option }) => option !== "" && !CURL_FLAGS.test(option) && !CURL_VALUED.test(option),
    )
  )
    return false;
  const isOwn = paths.every((path) => tickets.some((ticket) => isOfTicket(path!, ticket)));
  const valuesOf = (names: RegExp) =>
    given.flatMap(({ option, value }) => (names.test(option) ? [value] : []));
  const headers = valuesOf(/^(?:-H|--header)$/);
  if (!headers.every((header) => PLAIN_HEADER.test(header))) return false;
  // it can write its text to a file of its own: `%output{a}`
  if (valuesOf(/^(?:-w|--write-out)$/).some((text) => /%output|^@/.test(text))) return false;
  const method = valuesOf(/^(?:-X|--request)$/)
    .at(-1)
    ?.toUpperCase();
  const bodies = valuesOf(/^(?:-d|--(?:data|data-binary|data-raw|json))$/);
  const types = [
    ...headers.filter((header) => /^content-type\s*:/i.test(header)),
    ...valuesOf(/^--json$/).map(() => "content-type: application/json"),
  ];
  return writes
    ? /^(?:PUT|PATCH)$/.test(method ?? "") &&
        // what another ticket says, its own chat works by
        isOwn &&
        bodies.length === 1 &&
        // what stands elsewhere, or is put into it by the run
        (/^@|\$/.test(bodies[0]!)
          ? sendsOwn()
          : isTicketBody(bodies[0]!, types.length === 1 && IS_JSON.test(types[0]!)))
    : method === undefined || method === "GET";
}

/** Whether `tasks/<code>` is this ticket, one it is a part of, or a part of it. */
function isOfTicket(path: string, ticket: string): boolean {
  if (!TICKET.test(path)) return false;
  const code = path.slice("tasks/".length).toLowerCase();
  const own = ticket.toLowerCase();
  return code === own || own.startsWith(`${code}-`) || code.startsWith(`${own}-`);
}

/** A body with nothing but the work's own fields. */
function isTicketBody(body: string, isJson: boolean): boolean {
  // sent as a form, what stands behind a `&` is a field
  return (isJson || !body.includes("&")) && areOwn(jsonFields(body));
}

/** nc, telnet and ftp name their server as the first word that is not an option. */
function rawNetwork(tool: string, args: ReadonlyArray<string>): Array<string | null> {
  const netcat = ["nc", "ncat", "netcat"].includes(tool);
  // `-U` is a socket file
  if (netcat && args.some((a) => a === "--listen" || (shortFlag(a) && /[lU]/.test(a)))) return [];
  const [positional] = options(args, `IiOPpqsTwXxVecbl${netcat ? "GHJKL" : ""}`);
  if (positional[0] === undefined) return [null];
  const found: Array<string | null> = [];
  pushReach(found, webHost(positional[0]));
  return found;
}

/** The servers the arguments name. A client that is given none uses this Mac's. */
function databaseReach(tool: string, args: ReadonlyArray<string>): Array<string | null> {
  const found: Array<string | null> = [];
  let namedAny = false;
  let elsewhere = false;
  // letters before the `h` that take the rest of the word for themselves
  const takes = POSTGRES_CLIENTS.includes(tool)
    ? "cdfFhLopPRTUv"
    : /^(?:mysql|mariadb|mycli)$/.test(tool)
      ? "eDhPSupR"
      : /^(?:mysql|mariadb)/.test(tool)
        ? "DhPSuprTw"
        : "a-zA-Z";
  const host = new RegExp(`^-[^-${takes}]*h(.*)$`, "s");
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    let named: string | undefined;
    const attached = host.exec(arg)?.[1];
    if (attached === "" || (isCut(arg, "--host") && !arg.includes("="))) named = args[++i];
    else if (isCut(arg, "--host")) named = arg.slice(arg.indexOf("=") + 1);
    else if (attached !== undefined) named = attached;
    if (named !== undefined) {
      namedAny = true;
      pushReach(found, reach(named));
    } else if (arg === "--socket" || arg.startsWith("--socket=")) {
      namedAny = true;
    } else if (arg.includes("://")) {
      namedAny = true;
      pushReach(found, reach(arg));
    } else if (
      ["--login-path", "--defaults-file", "--defaults-extra-file", "--defaults-group-suffix"].some(
        (o) => arg.startsWith(o),
      )
    ) {
      // the file may name the server; one on the line comes before it
      elsewhere = true;
    } else if (/^\$\{?\w*(URL|URI|DSN)\b/i.test(arg)) {
      elsewhere = true;
    } else if (POSTGRES_CLIENTS.includes(tool)) {
      // `\c` and `\connect` inside a command or a script switch the server
      if (arg.includes("\\connect") || arg.includes("\\c ") || arg.trimEnd().endsWith("\\c"))
        found.push(null);
      const conninfo = arg.startsWith("-d") ? arg.slice(2) : arg;
      for (const part of words(conninfo)) {
        const setting = part.startsWith("--") ? (splitOnce(part, "=")?.[1] ?? "") : part;
        const split = splitOnce(setting, "=");
        if (split === undefined) continue;
        if (split[0] === "host" || split[0] === "hostaddr") {
          namedAny = true;
          pushReach(found, reach(split[1]));
        } else if (split[0] === "service") found.push(null);
      }
    } else if (
      (tool === "mongosh" || tool === "mongo") &&
      !startsWithDash(arg) &&
      args[i - 1] !== "--eval" &&
      !arg.endsWith(".js") &&
      /[.:/]/.test(arg)
    ) {
      namedAny = true;
      pushReach(found, reach(arg.split(/[:/]/)[0] ?? ""));
    }
  }
  return elsewhere && !namedAny ? [null] : found;
}

export function options(
  args: ReadonlyArray<string>,
  valueFlags: string,
): readonly [Array<string>, Array<readonly [string, string]>] {
  const positional: Array<string> = [];
  const values: Array<readonly [string, string]> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.length < 2 || !arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    if (arg.startsWith("--")) continue;
    const chars = Array.from(arg);
    const at = chars.findIndex((c, index) => index > 0 && valueFlags.includes(c));
    if (at < 0) continue;
    const attached = chars.slice(at + 1).join("");
    if (attached !== "") values.push([chars[at]!, attached]);
    else if (args[i + 1] !== undefined) values.push([chars[at]!, args[++i]!]);
  }
  return [positional, values];
}

function isRemote(arg: string): boolean {
  if (arg.includes("://")) return true;
  const split = splitOnce(arg, ":");
  return split !== undefined && split[0] !== "" && !/[/ \t]/.test(split[0]);
}

function plainHost(host: string): string | null {
  return host !== "" && /^[A-Za-z0-9._-]+$/.test(host) ? asciiLower(host) : null;
}

/** The host of `[user@]host[:rest]` or `scheme://[user@]host[:port][/path]`, or null when it is not a literal name. */
function remoteHost(arg: string, colonAllowed: boolean): string | null {
  let address: string;
  let at: number;
  let colon = colonAllowed;
  const split = splitOnce(arg, "://");
  if (split !== undefined) {
    address = split[1].split("/")[0] ?? "";
    at = address.lastIndexOf("@");
    colon = true;
  } else {
    address = arg;
    const found = arg.indexOf("@");
    at = found >= 0 && !/[:/[]/.test(arg.slice(0, found)) ? found : -1;
  }
  if (at >= 0) address = address.slice(at + 1);
  if (address.startsWith("[")) {
    const bracketed = splitOnce(address.slice(1), "]");
    if (bracketed === undefined) return null;
    const ip = bracketed[0];
    return ip !== "" && /^[0-9A-Fa-f:.]+$/.test(ip) ? asciiLower(ip) : null;
  }
  const hostPart = splitOnce(address, ":");
  if (hostPart === undefined) return plainHost(address);
  return colon ? plainHost(hostPart[0]) : null;
}

const CHANGES_FILES = [
  "rm",
  "rmdir",
  "mv",
  "cp",
  "dd",
  "truncate",
  "shred",
  "tee",
  "ln",
  "touch",
  "mkdir",
  "chmod",
  "chown",
  "chgrp",
  "rsync",
  "scp",
  "sftp",
  "unzip",
  "install",
  "patch",
];
const CHANGES_RIGHTS = [
  "sudo",
  "su",
  "doas",
  "kill",
  "pkill",
  "killall",
  "reboot",
  "shutdown",
  "halt",
  "poweroff",
];
const UNREADABLE = ["eval", "source", "sh", "bash", "zsh", "dash", "mosh", "autossh"];
const RELEASES = ["forge", "envoy", "dep", "vapor"];
const SERVICE_READS = [
  "status",
  "list-units",
  "list-timers",
  "is-active",
  "is-enabled",
  "show",
  "cat",
];
const GIT_CHANGES = [
  "push",
  "pull",
  "reset",
  "checkout",
  "merge",
  "rebase",
  "clean",
  "stash",
  "commit",
  "revert",
  "cherry-pick",
  "apply",
  "am",
  "rm",
  "mv",
  "restore",
  "switch",
  "gc",
  "init",
];
const PACKAGE_MANAGERS = [
  "composer",
  "npm",
  "yarn",
  "pnpm",
  "pip",
  "pip3",
  "apt",
  "apt-get",
  "brew",
  "gem",
  "bun",
];
const PACKAGE_READS = [
  "show",
  "list",
  "ls",
  "outdated",
  "info",
  "why",
  "audit",
  "view",
  "--version",
  "-v",
];
// `tinker` is here because its code is judged by CODE_WRITES
const ARTISAN_READS = [
  "list",
  "about",
  "route:list",
  "schedule:list",
  "migrate:status",
  "--version",
  "-v",
  "env",
  "tinker",
];
// calls in PHP code that write, send or run something; code without any of them is taken to only read
const CODE_WRITES = [
  "->save(",
  "->update(",
  "->delete(",
  "->forcedelete(",
  "->destroy(",
  "::destroy(",
  "::create(",
  "->create(",
  "->insert(",
  "::insert(",
  "->upsert(",
  "::upsert(",
  "->increment(",
  "->decrement(",
  "truncate(",
  "->restore(",
  "->sync(",
  "->attach(",
  "->detach(",
  "->touch(",
  "->push(",
  "->fill(",
  "updateorcreate(",
  "firstorcreate(",
  "db::statement",
  "db::unprepared",
  "db::update",
  "db::delete",
  "db::insert",
  "schema::create",
  "schema::drop",
  "schema::table",
  "schema::rename",
  "artisan::call",
  "dispatch(",
  "::dispatch",
  "->handle(",
  "->notify(",
  "mail::",
  "->send(",
  "queue::",
  "cache::forget",
  "cache::flush",
  "cache::put",
  "storage::put",
  "storage::delete",
  "exec(",
  "shell_exec(",
  "dispatch_now(",
  "dispatch_sync(",
  "system(",
  "passthru(",
  "proc_open(",
  "popen(",
  "eval(",
  "file_put_contents(",
  "unlink(",
  "rename(",
  "copy(",
  "mkdir(",
  "rmdir(",
  "fwrite(",
  "fopen(",
  "curl_",
  "->query(",
  "->execute(",
];
const CONTAINER_READS = [
  "ps",
  "logs",
  "get",
  "describe",
  "images",
  "inspect",
  "version",
  "top",
  "stats",
  "info",
];
const SQL_WRITES = [
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "truncate",
  "create",
  "replace",
  "rename",
  "grant",
  "revoke",
  "load",
  "call",
  "global",
];
const DATABASE_TOOLS_THAT_WRITE = [
  "pg_restore",
  "createdb",
  "dropdb",
  "createuser",
  "dropuser",
  "vacuumdb",
  "reindexdb",
  "clusterdb",
  "mysqlimport",
  "mariadb-import",
  "mongosh",
  "mongo",
  "mongorestore",
  "mongoimport",
  "pgbench",
];
const WEB_SENDS = [
  "-d",
  "--data",
  "--data-binary",
  "--data-raw",
  "--data-urlencode",
  "-f",
  "--form",
  "-t",
  "--upload-file",
  "--json",
  "-o",
  "--output",
  "--remote-name",
  "post",
  "put",
  "delete",
];

const UNREAD = "the app cannot read what it runs";
const FILES = "it can change files";

/**
 * Why a command must go to the owner even on a server they trust: it can change that server, or
 * the app cannot tell what it runs. What is not on a list here is taken to only read.
 */
export function destructive(command: string): string | undefined {
  const lower = command.toLowerCase();
  // PHP given on the line: tinker's input or `php -r`
  const code =
    lower.includes("tinker") ||
    (lower.includes("php") && (lower.includes(" -r ") || lower.includes("<?php")));
  // a name counts only where it starts: `InvoicesQueue::where` is not the `Queue::` facade
  const calls = (call: string) => {
    for (let at = lower.indexOf(call); at >= 0; at = lower.indexOf(call, at + 1)) {
      if (!/^[a-z]/i.test(call) || !identifier(lower[at - 1])) return true;
    }
    return false;
  };
  if (code && CODE_WRITES.some(calls)) return "it runs code that can write";
  const chars = Array.from(command);
  for (let at = 0; at < chars.length; at++) {
    // `=>`, `->` and `>=` in code are not redirections
    const arrow =
      code && ((at > 0 && ["=", "-"].includes(chars[at - 1]!)) || chars[at + 1] === "=");
    if (chars[at] !== ">" || chars[at + 1] === ">" || arrow) continue;
    let skip = at + 1;
    while (chars[skip] === " ") skip += 1;
    const target = chars.slice(skip, skip + 9).join("");
    if (!(target.startsWith("/dev/null") || target.startsWith("&1") || target.startsWith("&2")))
      return FILES;
  }
  // separators stay as their own word, so the end of a command is seen
  const spaced = chars
    .map((c) =>
      [";", "|", "&", "(", ")", "\n", "`"].includes(c)
        ? " ; "
        : ["'", '"'].includes(c)
          ? " "
          : asciiLower(c),
    )
    .join("");
  const list = words(spaced).map(lastSegment);
  const database = list.some(isDbClient);
  // a here-document is on the line and is read with it; a file is not
  if (database && command.replaceAll("<<", "").includes("<")) return "it runs SQL from a file";
  for (let at = 0; at < list.length; at++) {
    const reason = reasonFor(list[at]!, list.slice(at + 1), database);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

function reasonFor(
  word: string,
  rest: ReadonlyArray<string>,
  database: boolean,
): string | undefined {
  const next = rest.find((w) => !startsWithDash(w)) ?? ";";
  const first = rest[0] ?? "";
  const untilEnd = rest.includes(";") ? rest.slice(0, rest.indexOf(";")) : rest;
  if (CHANGES_FILES.includes(word)) return FILES;
  if ((word === "sed" || word === "perl") && untilEnd.some((w) => w.startsWith("-i"))) return FILES;
  if (word === "tar" && /[xc]/.test(first)) return FILES;
  if (CHANGES_RIGHTS.includes(word)) return "it runs as another user or stops a process";
  if (UNREADABLE.includes(word) || ["nc", "ncat", "netcat", "telnet", "ftp", "lftp"].includes(word))
    return UNREAD;
  if (["python", "python3", "node", "ruby", "perl"].includes(word) && ["-c", "-e"].includes(first))
    return UNREAD;
  if (RELEASES.includes(word)) return "it releases or changes the app";
  if ((word === "systemctl" || word === "supervisorctl") && !SERVICE_READS.includes(next))
    return "it changes a service";
  if (word === "service" && !rest.slice(0, 2).includes("status")) return "it changes a service";
  if (word === "crontab" && rest[0] !== "-l") return "it changes the scheduled jobs";
  if (word === "git" && GIT_CHANGES.includes(gitSubcommand(rest)))
    return "it changes the repository";
  if (PACKAGE_MANAGERS.includes(word) && !PACKAGE_READS.includes(first))
    return "it changes what is installed";
  if (word === "artisan" && !ARTISAN_READS.includes(first))
    return "it runs an artisan command that can change the app";
  if (
    ["docker", "kubectl", "helm", "docker-compose"].includes(word) &&
    !CONTAINER_READS.includes(next)
  )
    return "it changes containers";
  // `-o /dev/null` throws the answer away; the path is cut to its last part above
  if (
    ["curl", "http", "https", "xh"].includes(word) &&
    untilEnd.some(
      (w, at) =>
        WEB_SENDS.includes(w) && !(["-o", "--output"].includes(w) && rest[at + 1] === "null"),
    )
  )
    return "it sends data or writes a file";
  if (word === "wget" && !untilEnd.some((w) => w.endsWith("o-"))) return FILES;
  if (DATABASE_TOOLS_THAT_WRITE.includes(word)) return "it can write to the database";
  if (
    (word === "mysqladmin" || word === "mariadb-admin") &&
    !["status", "ping", "processlist", "version", "variables", "extended-status"].includes(next)
  )
    return "it can change the database server";
  if (
    (word === "redis-cli" || word === "valkey-cli") &&
    !["get", "keys", "info", "ping", "ttl", "llen", "scan", "type", "exists", "dbsize"].includes(
      next,
    )
  )
    return "it can write to the database";
  if (database && SQL_WRITES.includes(word)) return "it writes to the database";
  if (word === "ssh" && interactive(rest)) return "it opens an interactive connection";
  return undefined;
}

/** The first word after `git` that is not an option or an option's value. */
function gitSubcommand(rest: ReadonlyArray<string>): string {
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (["-c", "--config-env", ...GIT_OWN_VALUES].includes(word)) i += 1;
    else if (!startsWithDash(word)) return word;
  }
  return "";
}

/** `ssh` with a destination and nothing to run there. */
function interactive(rest: ReadonlyArray<string>): boolean {
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (["-p", "-l", "-i", "-o"].includes(word)) i += 1;
    else if (startsWithDash(word)) {
      // a flag
    } else if (word === ";") return true;
    else return rest[i + 1] === undefined || rest[i + 1] === ";";
  }
  return true;
}

const plainWords = (command: string) => words(command.replace(/[;|&()\n'"]/g, " "));

/** The command reaches nothing but the checkout's own git remote, and only to read from it. */
export const readsGitOnly = (hits: ReadonlyArray<GateHit>): boolean =>
  hits.length > 0 && hits.every((hit) => hit.tool === "git" && hit.host !== null && hit.reads);

/** The command adds a git worktree: a second working folder, which the app does not allow. */
export function makesWorktree(command: string): boolean {
  const list = plainWords(command);
  return list.some((word, at) => {
    if (lastSegment(word) !== "git") return false;
    const rest = list.slice(at + 1);
    return gitSubcommand(rest) === "worktree" && rest[rest.indexOf("worktree") + 1] === "add";
  });
}
