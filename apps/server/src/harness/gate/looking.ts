// Whether a line for a live server only looks. Everything here is a list of what is understood: the
// program, its options and the form of what it is told. Whatever is not on it is no proof of harm; it
// is a reason to ask the owner. PHP that an app runs is not on it at all: what `with('x')` or `->x`
// calls is known only to the app.
import { isCut, marks, optionsOf, plain, read, split, type Simple } from "./shellText.ts";

/** What can hold a password or a key, by its name. */
const SECRET =
  /(?:^|[/\s:='"])\.env(?![\w-])|(?:^|[/\s:])\.(?:ssh|aws|azure|okta|gnupg|netrc|pgpass|npmrc|yarnrc|pypirc|git-credentials|htpasswd|docker|dockercfg|kube|s3cfg|boto|terraformrc|terraform\.d)(?![\w-])|\.git\/(?:(?:(?!\.git\/)\S)*\/)?config\b|\.gitconfig|(?:^|[/\s:])\.config\/(?:gcloud|gh|hub|glab-cli|op|git|rclone|composer|doctl|configstore)(?![\w-])|\bhosts\.yml|rclone\.conf|kubeconfig|\.(?:pem|key|p12|pfx|p8|kdbx|cnf)(?![\w-])|\bid_(?:rsa|dsa|ecdsa|ed25519)|shadow\b|credential|secret|passw|private.?key|api.?key|token|auth\.json|wp-config|parameters\.(?:php|ya?ml)|settings\.inc\.php|config\/(?:database|services|mail|app)\.php|\benv\.php|\/proc\/|\/environ\b|_history\b/i;
/** Where a database keeps who may sign in to it, and with what. */
const SIGN_INS =
  /\bmysql\.(?:user|global_priv|servers|slave_master_info)\b|\bpg_(?:shadow|authid|user_mappings?|subscription)\b|\bauthentication_string\b|\bshow\s+(?:create\s+user|grants)\b|\\deu/i;
/** A pattern that also matches names which start with a dot. */
const HIDDEN_NAMES = /(?:^|\/)\.[^/\s]*[*?[{]/;
export const namesSecret = (text: string) =>
  SECRET.test(text) || SIGN_INS.test(text) || HIDDEN_NAMES.test(text);

/** Any arguments: they print, and have no option that writes or runs. */
const PRINTERS = new Set(
  "basename cat cd cksum cmp comm cut df dirname du echo egrep expr false fgrep fold free grep groups head id join last ls lsb_release lsblk lscpu md5sum nl nproc od paste pwd readlink realpath rev seq sha1sum sha256sum sleep stat strings tac tail test tr true type uname uptime vmstat w wait wc which who whoami zcat zgrep [ : break continue".split(
    " ",
  ),
);
/** They show names and numbers, never what is in a file, so a word only the run knows gives nothing away. */
const SHOWS_NAMES = /^(?:\[|basename|cd|dirname|echo|ls|seq|sleep|stat|test|true)$/;
/** They take what they print from the words that are put behind them, and nothing more. */
const FED = /^(?:basename|ls|stat)$/;
const SERVICE_READS =
  /^(?:status|is-active|is-enabled|is-failed|list-units|list-timers|list-unit-files)$/;
const GIT_READS =
  /^(?:blame|describe|diff|for-each-ref|log|ls-files|merge-base|rev-list|rev-parse|shortlog|show|status)$/;
const GIT_FLAGS =
  /^(?:-\d+|-[1abnpsuvrzwMCSGL][^\s]*|--|--(?:abbrev-commit|abbrev-ref|all|always|branch|branches|cached|cherry-pick|count|decorate|first-parent|follow|graph|is-ancestor|left-right|merges|name-only|name-status|no-color|no-decorate|no-merges|no-patch|numstat|oneline|others|patch|porcelain|reverse|shortstat|short|show-toplevel|staged|stat|summary|tags|verify)|--(?:abbrev|after|author|before|color|contains|date|decorate|diff-filter|format|grep|max-count|pretty|short|since|sort|stat|until|untracked-files)=.*)$/;
const ARTISAN_READS =
  /^(?:about|env|event:list|horizon:(?:list|status|supervisors)|list|migrate:status|model:show|queue:failed|route:list|schedule:list|--version|-V)$/;
const REDIS_READS =
  /^(?:dbsize|exists|get|hget|hgetall|hlen|info|keys|lastsave|llen|lrange|ping|scan|scard|smembers|strlen|ttl|type|zcard|zrange)$/i;
/** Set before a command, these change how it prints and not what it does. */
const HARMLESS_SET =
  /^(?:LANG|LC_[A-Z]+|TZ|COLUMNS|TERM|NO_COLOR|MYSQL_PWD|PGPASSWORD|PGCONNECT_TIMEOUT)$/;
/** Names of a line's own: none that a shell or a program reads for itself. */
const OWN_NAME =
  /^(?!(?:path|cdpath|fpath|manpath|module_path|psvar|prompt|argv|status|ifs|home)$|\w*_proxy$)[a-z]\w*$|^(?:[A-Z]|(?:APP|BASE|BRANCH|CURRENT|DATE|DAY|DB|DIR|DOMAIN|FILE|FOLDER|HASH|HEAD|LOG|LOGS|NAME|NOW|OUT|ROOT|SHA|SITE|SRC|TABLE|TODAY|WEB)(?:_?(?:DIR|PATH|FILE|ROOT|NAME|\d+))?)$/;
/** What a server sets itself and holds no password. */
const KNOWN_NAME = /^(?:HOME|HOSTNAME|LANG|PWD|SHELL|UID|USER)$/;
const SYSTEM_FOLDER = /^\/(?:usr\/(?:local\/)?)?s?bin\//;

/** Folders of an application that hold no settings, and none that could be the whole application. */
const CODE_FOLDER =
  /(?:^|\/)(?:classes|controllers|database|logs?|modules|resources|routes|storage|templates|tests|themes|vendor|views)(?:\/|$)|(?:^|\/)(?:lib|override|packages|public|src)\/?$|^(?:\.\/)?app\/\w/;
/** Nothing that by its place could hold an application's settings. */
export const isCodeFolder = (path: string) => CODE_FOLDER.test(path) && !path.includes("..");
/** A pattern that can stand for a settings file without naming it: `wp-c*`. */
const hidesName = (word: string) =>
  /[*?[]/.test(word) && !isCodeFolder(word) && !/\.log\b/.test(word);

const every = (args: ReadonlyArray<string>, rule: RegExp) => args.every((arg) => rule.test(arg));

/**
 * The words that are no option, when every option is one of `flags`, or one of `valued` with the word
 * behind it; `undefined` when another one stands there.
 */
function told(
  args: ReadonlyArray<string>,
  flags: RegExp,
  valued?: RegExp,
): ReadonlyArray<string> | undefined {
  const named: Array<string> = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (valued?.test(arg) === true) {
      if (++at >= args.length) return undefined;
    } else if (flags.test(arg)) continue;
    else if (arg.startsWith("-")) return undefined;
    else named.push(arg);
  }
  return named;
}

/** awk that prints columns, counts and sums. Judged as it is written, texts and patterns included. */
const AWK_CALLS =
  /^(?:print|printf|if|for|while|length|substr|split|index|match|sub|gsub|sprintf|int|tolower|toupper|strftime|in|else)$/;
const printsColumns = (code: string) =>
  !/[|>@\\`]|system|getline|ENVIRON|PROCINFO|SYMTAB|FUNCTAB|ARG[CVI]/.test(code) &&
  !/(?:^|[({,~!;&=]\s*)\/[^/\n]*["']/.test(code) &&
  [...code.matchAll(/(?<!\w)\d*([A-Za-z_]\w*)\s*\(/g)].every(([, name]) => AWK_CALLS.test(name!));

/** A page that anybody can open. An address of the server's own network may be one that acts. */
const PUBLIC_PAGE =
  /^https?:\/\/(?!(?:[\w-]+\.)*(?:local|localhost|localdomain|internal|intranet|lan|home|corp|test)(?:[:/?]|$))(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?][\w./~%+,:=&?#-]*)?$/i;

function fetchesPage(args: ReadonlyArray<string>): boolean {
  const pages = told(
    args,
    /^(?:-[sSfIikv]+|--(?:silent|show-error|fail|head|include|insecure|compressed))$/,
    /^(?:-[sSfIikv]*[mow]|--(?:max-time|connect-timeout|output|write-out))$/,
  );
  return (
    pages !== undefined &&
    pages.length > 0 &&
    every(pages, PUBLIC_PAGE) &&
    args.every((arg, at) => {
      const option = args[at - 1] ?? "";
      if (/^(?:-\w*o|--output)$/.test(option)) return arg === "/dev/null";
      if (/^(?:-\w*m|--max-time|--connect-timeout)$/.test(option)) return /^[\d.]+$/.test(arg);
      // `%output{file}` writes one
      return !/^(?:-\w*w|--write-out)$/.test(option) || /^(?:[^%@]|%\{\w+\})+$/.test(arg);
    })
  );
}

/** Whether a program only looks with what it is told. */
function looks(tool: string, args: ReadonlyArray<string>): boolean {
  const [first = "", ...rest] = args;
  if (/^(?:e|f|z)?grep$/.test(tool)) {
    // it reads every file below, the ones with passwords too
    const deep = args.some((arg) => /^-[a-zA-Z]*[rRd]|^--(?:r(?!eg)|der|dir)/.test(arg));
    const told = optionsOf(args, "efmABCdD", (long) => isCut(long, "--regexp", "--file"));
    const named = told.flatMap(({ option, value }) => (option === "" ? [value] : []));
    // the pattern is a word of its own only where no option holds one
    const holds = told.some(
      ({ option }) => /^-[ef]$/.test(option) || isCut(option, "--regexp", "--file"),
    );
    const files = holds ? named : named.slice(1);
    return deep ? files.length > 0 && files.every(isCodeFolder) : !files.some(hidesName);
  }
  if (PRINTERS.has(tool)) return SHOWS_NAMES.test(tool) || tool === "tr" || !args.some(hidesName);
  if (/^php[\d.]*$/.test(tool)) {
    if (first === "-l") return args.length === 2;
    if (args.length === 1) return /^-[vm]$/.test(first);
    return (
      first === "artisan" &&
      ARTISAN_READS.test(rest[0] ?? "") &&
      every(rest.slice(1), /^(?:-v+|--[\w-]+(?:=[\w.:/*-]*)?|[\w.:/-]+)$/)
    );
  }
  switch (tool) {
    case "printf":
      return !first.startsWith("-");
    case "ps":
      // a bare `e` prints what every program was started with
      return (
        told(
          args.slice(/^[auxfwlj]+$/.test(first) ? 1 : 0),
          /^(?:-[eAafFlwjHT]+|--(?:no-headers|sort=[\w%,+-]+))$/,
          /^-[eAafFw]*[opCu]$/,
        )?.length === 0 && !args.some((arg) => /env/i.test(arg))
      );
    case "lsof":
      return told(args, /^-(?:[nPtUl]+|[nP]*i.*)$/, /^-[pu]$/) !== undefined;
    case "set":
      // alone it prints every variable
      return args.length > 0 && every(args, /^(?:[-+][eux]+|-o|pipefail|-euo)$/);
    case "exit":
      return every(args, /^\d+$/);
    case "read":
      return args.every((arg) => arg === "-r" || OWN_NAME.test(arg));
    case "date":
      // a word of its own, and `-s`, set the clock
      return args.every(
        (arg, at) =>
          /^(?:\+.*|-u|-R|-I\w*|--utc|--iso-8601.*|--date=.*|-d)$/s.test(arg) ||
          args[at - 1] === "-d",
      );
    case "hostname":
      return every(args, /^-[fisdAI]$/);
    case "uniq":
      // the second name is the file it writes
      return (told(args, /^-[cdiu]+$/)?.length ?? 2) < 2;
    case "sort":
      return told(args, /^-(?:[bdfghMnRrsuVz]+|[kt].*)$/)?.some(hidesName) === false;
    case "find":
      return (
        told(
          args,
          /^-(?:not|o|a|or|and|print|print0|ls|prune|empty|readable|daystart|xdev|mount|depth|[HLP])$/,
          /^-(?:i?name|i?path|i?regex|type|maxdepth|mindepth|[mac]time|[mac]min|newer\w*|size|user|group|perm|printf)$/,
        ) !== undefined
      );
    case "tree":
      return told(args, /^-[adfilhpsDC]+$/, /^-[LIP]$/) !== undefined;
    case "awk":
    case "gawk":
    case "mawk": {
      const [code, ...files] = told(args, /^-F.+$/s, /^-[vF]$/) ?? [];
      return code !== undefined && printsColumns(code) && !files.some(hidesName);
    }
    case "sed": {
      const [code = "", ...files] = told(args, /^-(?:n|E|r|nE)$/) ?? [];
      if (files.some(hidesName)) return false;
      return (
        /^s([#/|,])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gpI\d]*$/.test(code) ||
        (args.some((arg) => /^-nE?$/.test(arg)) &&
          /^(?:\d+|\$|\/[^/\n]*\/)(?:,(?:\+?\d+|\$|\/[^/\n]*\/))?p$/.test(code))
      );
    }
    case "jq":
      return (
        told(
          args,
          /^(?:-[rcesSnaMCj]+|--(?:raw-output|compact-output|slurp|sort-keys|exit-status|null-input|tab))$/,
        ) !== undefined && !/env|import|include|modulemeta/i.test(args.join(" "))
      );
    case "git": {
      const [command = "", ...given] = first === "-C" ? rest.slice(1) : args;
      if (command === "branch") return every(given, /^(?:-[avr]+|--show-current|--list|--all)$/);
      if (command === "remote") return every(given, /^-v$/);
      return GIT_READS.test(command) && told(given, GIT_FLAGS) !== undefined;
    }
    case "systemctl":
      return (
        SERVICE_READS.test(first) &&
        told(rest, /^(?:-l|--(?:no-pager|all|full|(?:state|type|lines)=\w+))$/, /^-n$/) !==
          undefined
      );
    case "service":
      return args.length === 2 && /^[\w@.-]+$/.test(first) && rest[0] === "status";
    case "supervisorctl":
      return first === "status" && every(rest, /^[\w:*-]+$/);
    case "journalctl":
      return (
        told(
          args,
          /^(?:-[kbrxe]+|-n\d+|-u[\w@.-]+|--(?:no-pager|reverse|utc|boot|dmesg)|--(?:since|until|unit|lines|priority|output|grep)=.*)$/,
          /^(?:-[unpog]|--(?:since|until|unit|lines|priority|output|grep))$/,
        ) !== undefined
      );
    case "crontab":
      return args.length === 1 && first === "-l";
    case "nginx":
      return args.length === 1 && /^-[tvV]$/.test(first);
    case "composer":
      return (
        /^(?:show|outdated|--version|-V)$/.test(first) &&
        every(rest, /^(?:--(?:direct|latest|installed|tree|locked|format=\w+)|[a-z][\w./*-]*)$/)
      );
    case "node":
    case "npm":
      return args.length === 1 && /^(?:-v|--version)$/.test(first);
    case "docker":
    case "podman":
      return (
        /^(?:ps|logs|images|port|version)$/.test(first) ||
        // more words are options of `ps`, which can print what a program was started with
        (first === "top" && args.length === 2) ||
        (first === "stats" && rest.includes("--no-stream"))
      );
    case "redis-cli": {
      const at = args.findIndex(
        (arg, i) => !/^-[np]$/.test(arg) && !/^-[np]$/.test(args[i - 1] ?? ""),
      );
      return (
        every(args.slice(0, Math.max(at, 0)), /^(?:-[np]|\d+)$/) && REDIS_READS.test(args[at] ?? "")
      );
    }
    case "mysql":
    case "mariadb":
    case "psql":
      return readsDatabase(tool, args, []);
    case "curl":
      return fetchesPage(args);
    case "timeout":
      return /^\d+[smh]?$/.test(first) && looksAt(rest);
    case "xargs": {
      const at = args.findIndex(
        (arg, index) => !arg.startsWith("-") && !/^-[nI]$/.test(args[index - 1] ?? ""),
      );
      return (
        every(args.slice(0, Math.max(at, 0)), /^(?:-[0r]+|-n\d*|-I|\{\}|-I\{\}|\d+)$/) &&
        FED.test(args[at] ?? "") &&
        looksAt(args.slice(at))
      );
    }
    default:
      return false;
  }
}

function looksAt([program = "", ...args]: ReadonlyArray<string>): boolean {
  const tool = program.replace(SYSTEM_FOLDER, "");
  return !tool.includes("/") && looks(tool, args);
}

/** A word of a statement that changes something, or a call that does. */
const SQL_WRITES =
  /\b(?:insert|update|delete|drop|alter|truncate|create|replace|rename|grant|revoke|load|call|copy|do|execute|prepare|merge|lock|set|reset|vacuum|analyze|reindex|cluster|refresh|comment|security|import|into|for\s+(?:update|share|no)|begin|commit|outfile|dumpfile|listen|notify|handler|kill|flush|shutdown|install|optimize|repair|nextval|setval|set_config|pg_(?:terminate|cancel|reload|rotate|switch|read|write|ls|stat_reset|notify|advisory|create|drop|promote|start|stop|backup|logical|replication)\w*|lo_\w+|dblink\w*|query_to_xml\w*|get_lock|sleep|benchmark|load_file|sys_\w+)\b/i;

/** Functions that only work something out, and the words that stand before a bracket. */
const SQL_READS = new Set(
  "abs age all and any array array_agg array_length array_to_string as ascii avg bit_length bool_and bool_or by case cast ceil ceiling char_length character_length coalesce concat concat_ws count current_setting date date_add date_format date_part date_sub date_trunc datediff day dayofweek decimal dense_rank distinct else exists extract filter first_value floor format format_bytes from from_unixtime greatest group_concat having hour if ifnull in instr interval is isnull json_agg json_array_length json_contains json_extract json_length json_object json_unquote jsonb_agg jsonb_array_length jsonb_pretty jsonb_typeof lag last_value lateral lead least left length like locate lower lpad ltrim make_interval max md5 min minute mod month not now nullif numeric on or order over partition percent_rank pg_database_size pg_get_constraintdef pg_get_indexdef pg_get_viewdef pg_relation_size pg_size_pretty pg_table_size pg_total_relation_size position quarter rank regexp_matches regexp_replace replace right round row row_number row_to_json rpad rtrim second select sign split_part sqrt strftime string_agg strpos substr substring sum table_name then timediff timestamp timestampdiff to_char to_date to_json to_jsonb to_number to_timestamp trim trunc truncate unix_timestamp unnest upper using values varchar version week weekday when where with year".split(
    " ",
  ),
);

/** Words at the start of a line that the client takes for a command of its own. */
const CLIENT_COMMANDS =
  /^[ \t\v\f]*(?:system|source|tee|pager|nopager|edit|delimiter|charset|connect|use|print|go|ego|notee)\b/im;

/** SQL that only asks: each statement starts as a question, and no word in it changes anything. */
export function readsSql(sql: string): boolean {
  if (SIGN_INS.test(sql.replace(/["'`]/g, ""))) return false;
  // psql's own: `\d`, `\dt public.*`
  if (/^\\(?:d[a-zA-Z]*\+?|l\+?)(?:[ \t]+[\w.*"]+)?\s*;?$/.test(sql.trim())) return true;
  // what stands in quotes is a value or a name: `where event = 'update'`
  const words = sql
    .replace(/'[^']*'|"[^"]*"/g, (held) => (held.startsWith("'") ? "''" : '""'))
    // it only keeps the rest from writing, or says which of the databases is meant
    .replace(
      /(^|;)\s*(?:set\s+(?:session\s+)?transaction\s+read\s+only|use\s+(?!(?:mysql|sys|performance_schema|information_schema)\b)\w+)\s*(?=;)/gi,
      "$1",
    );
  // an escape, a comment or a quote that stays open can hide where a text ends
  if (/[\\`$]|\.\s|\s\./.test(sql) || /--|\/\*|#|['"]/.test(words.replace(/''|""/g, " ")))
    return false;
  const statements = words
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  return (
    statements.length > 0 &&
    !CLIENT_COMMANDS.test(words) &&
    statements.every(
      (statement) =>
        /^show\b/i.test(statement) ||
        (/^(?:select|explain|desc(?:ribe)?|table|values|with)\b/i.test(statement) &&
          !SQL_WRITES.test(statement) &&
          // a function of the database's own can do anything
          [...statement.matchAll(/(?<![\w"'.\])])([\w"'.\])]+)\s*\(/g)].every(([, name]) =>
            SQL_READS.has(name!.toLowerCase()),
          )),
    )
  );
}

/** A name, a number, a path of a socket, or one whole variable. */
const PLAIN_VALUE = /^(?:[\w.@/-]+|\$\{?\w+\}?)$/;
/** `postgres://me@host/shop`, without settings of its own behind it. */
const DATABASE_URL = /^(?:postgres(?:ql)?|mysql):\/\/[^\s?'"`$\\]+$/;
interface Client {
  readonly flags: RegExp;
  /** Options with a plain value, in the word behind them or attached. */
  readonly valued: RegExp;
  readonly attached: RegExp;
  /** Options with SQL. */
  readonly code?: RegExp;
}
const MYSQL = {
  valued: /^(?:-[hPuDS]|--(?:host|port|user|database|socket))$/,
  attached: /^(?:-[hPuDS]|--(?:host|port|user|database|socket)=)(.+)$/s,
};
const POSTGRES = {
  valued: /^(?:-[hpU]|--(?:host|port|username))$/,
  attached: /^(?:-[hpU]|--(?:host|port|username)=)(.+)$/s,
};
const CLIENTS: Readonly<Record<string, Client>> = {
  mysql: {
    ...MYSQL,
    flags:
      /^(?:-p.*|--password(?:=.*)?|-[NBstvrE]+|--(?:batch|silent|raw|table|vertical|skip-column-names|default-character-set=\w+|protocol=\w+|connect-timeout=\d+))$/s,
    code: /^(?:-[NBstvrE]*e|--execute=?)(.*)$/s,
  },
  psql: {
    valued: /^(?:-[hpUd]|--(?:host|port|username|dbname))$/,
    attached: /^(?:-[hpUd]|--(?:host|port|username|dbname)=)(.+)$/s,
    flags:
      /^(?:-[tAxqXw1]+|-F.|--(?:tuples-only|no-align|csv|no-psqlrc|quiet|expanded|no-password|pset=pager=off)|-Ppager(?:=off)?)$/,
    code: /^(?:-[tAxqXw1]*c|--command=?)(.*)$/s,
  },
  mysqldump: {
    ...MYSQL,
    flags:
      /^(?:-p.*|--password(?:=.*)?|-d|--(?:no-data|no-create-info|no-create-db|single-transaction|quick|no-tablespaces|routines|triggers|events|hex-blob|complete-insert|tables|skip-[\w-]+|set-gtid-purged=OFF|column-statistics=0|ignore-table=[\w.]+|default-character-set=\w+))$/s,
  },
  mysqlshow: { ...MYSQL, flags: /^(?:-p.*|--password(?:=.*)?)$/s },
  pg_dump: {
    valued: /^(?:-[hpUdtTnN]|--(?:host|port|username|dbname|table|schema))$/,
    attached:
      /^(?:-[hpUdtTnN]|--(?:host|port|username|dbname|(?:exclude-)?(?:table|schema|table-data))=)(.+)$/s,
    flags:
      /^(?:-[saOxw]+|-F[cp]|--(?:schema-only|data-only|no-owner|no-privileges|no-acl|no-password|inserts|column-inserts|if-exists|clean))$/,
  },
  pg_isready: { ...POSTGRES, flags: /^-q$/ },
};

/** A database client that only asks. What it reads on its input has to be written out. */
export function readsDatabase(
  tool: string,
  args: ReadonlyArray<string>,
  inputs: ReadonlyArray<string>,
): boolean {
  const name = tool.replace(/^mariadb$/, "mysql").replace(/^mariadb-dump$/, "mysqldump");
  const client = Object.hasOwn(CLIENTS, name) ? CLIENTS[name]! : undefined;
  if (client === undefined) return false;
  const code: Array<string> = [];
  const isValue = (value: string) => PLAIN_VALUE.test(value) || DATABASE_URL.test(value);
  if (args.some((arg) => SIGN_INS.test(arg))) return false;
  // `mysql` itself is the database with the sign-ins
  const isServers = (arg: string, at: number) =>
    /^(?:-D|--database=)?mysql$/.test(arg) &&
    !/^(?:-[uhPS]|--(?:user|host))$/.test(args[at - 1] ?? "");
  if (name.startsWith("mysql") && args.some(isServers)) return false;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    const written = client.code?.exec(arg)?.[1];
    if (client.valued.test(arg)) {
      if (!isValue(args[++at] ?? "")) return false;
    } else if (client.flags.test(arg)) continue;
    else if (written !== undefined) code.push(written === "" ? (args[++at] ?? "") : written);
    else {
      const value = client.attached.exec(arg)?.[1];
      if (value === undefined ? arg.startsWith("-") || !isValue(arg) : !isValue(value))
        return false;
    }
  }
  if (client.code === undefined) return true;
  // it runs both what it is told and what it reads
  const texts = [...code, ...(code.length > 0 ? [] : inputs)];
  return texts.length > 0 && texts.every(readsSql);
}

/** `$(ls -t storage/logs/*.log | head -1)`: one file, whose folder and ending are written out. */
const NEWEST = /^\s*ls(?: -[1tr]+)* ([\w./*-]+\.\w+) *\| *(?:head|tail) (?:-n ?)?-?1\s*$/;

/** What each variable was given in the line. */
type Given = Map<string, ReadonlyArray<string>>;
const MAX_WAYS = 64;
/** Stands for what only the run puts there. */
const OPEN = "\u0000";
const isOpen = (word: string) => /[$\u0000\u0003]/.test(word);

/** A word with its variables filled in, in every way the line allows. */
function ways(word: string, given: Given): ReadonlyArray<string> {
  let found: ReadonlyArray<string> = [word];
  for (const [name, values] of given) {
    const variable = new RegExp(`[$\\u0003](?:${name}(?!\\w)|\\{${name}\\})`, "g");
    found = found.flatMap((one) =>
      one.search(variable) >= 0
        ? values.map((value) =>
            // an unquoted value is split at its spaces, so it is not one word
            one.replace(variable, (used) =>
              used.startsWith("\u0003") && /\s/.test(value) ? OPEN : value,
            ),
          )
        : [one],
    );
    if (found.length > MAX_WAYS) return [OPEN];
  }
  return found;
}

const namesSeveral = (text: string) =>
  text.split(/\s+/).some((word) => {
    const at = word.search(/(?<![%$\u0003])\{/);
    return at >= 0 && /,|\.\./.test(word.slice(at));
  });

function looksSimple(
  simple: Simple,
  subs: ReadonlyArray<string>,
  depth: number,
  given: Given,
): boolean {
  // `'a[$(x)]'` is run where the shell counts with it
  if (simple.words.some((word) => /\u0002[({[]|`/.test(word))) return false;
  const keep = (name: string, values: ReadonlyArray<string>) =>
    given.set(name, [...new Set([...(given.get(name) ?? []), ...values])].slice(0, MAX_WAYS));
  const targets = simple.redirects.map(({ target }) => target);
  for (const { op, target } of simple.redirects)
    if (
      op.includes(">")
        ? !/^\/dev\/(?:null|stdout|stderr)$/.test(target)
        : isOpen(target) || /^\/dev\/(?:tcp|udp)/.test(target)
    )
      return false;
  const { assigned, command } = split(simple.words);
  const before = simple.words.slice(0, simple.words.length - command.length);
  if (before.some((word) => /^(?:export|local|readonly|declare|typeset)$/.test(word))) return false;
  if (assigned.some(({ name }) => !(command.length > 0 ? HARMLESS_SET : OWN_NAME).test(name)))
    return false;
  for (const mark of [...simple.words, ...targets, ...simple.bodies].flatMap(marks))
    if (!looksAll(subs[mark]!, depth + 1, new Map(given))) return false;
  const shown = (word: string) =>
    ways(
      word.replace(
        /\u0000(\d+)\u0000/g,
        (_, mark) => NEWEST.exec(subs[Number(mark)]!)?.[1] ?? OPEN,
      ),
      given,
    );
  // `cd config; cat services.php` reads config/services.php
  const folders = given.get("PWD") ?? [];
  for (const word of [...simple.words, ...targets])
    for (const way of shown(word))
      if (
        // what `${x:-y}` is, only the run says
        /[$\u0003]\{(?!\w+\})/.test(way) ||
        // a name the line does not give may hold a password
        [...way.matchAll(/[$\u0003]\{?([A-Za-z_]\w*)/g)].some(
          ([, name]) => !KNOWN_NAME.test(name!) && !given.has(name!),
        ) ||
        namesSecret(plain(way)) ||
        (/^[^/~$-]/.test(way) &&
          folders.some((folder) => namesSecret(`${folder}/${plain(way)}`))) ||
        // `{.en,x}v` is several names
        namesSeveral(way)
      )
        return false;
  for (const { name, adds, value } of assigned) {
    const values = shown(value);
    const held = given.get(name) ?? [];
    keep(name, adds ? held.flatMap((one) => values.map((more) => one + more)) : values);
  }
  const [program = "", ...args] = command;
  if (program === "") return true;
  if (isOpen(program)) return false;
  if (program === "for") {
    const [name = "", word, ...list] = args;
    keep(name, list.flatMap(shown));
    return word === "in" && OWN_NAME.test(name);
  }
  if (program === "cd") {
    const into = args
      .filter((arg) => !arg.startsWith("-"))
      .flatMap(shown)
      .map(plain);
    keep(
      "PWD",
      into.flatMap((to) => [to, ...(/^[/~]/.test(to) ? [] : folders.map((at) => `${at}/${to}`))]),
    );
  }
  if (program === "read") for (const name of args) if (name !== "-r") keep(name, [OPEN]);
  const tool = plain(program).replace(SYSTEM_FOLDER, "");
  // each word can stand for several; what is understood has to hold for all of them
  const filled = args.map(shown);
  if (filled.filter(({ length }) => length > 1).length > 1) return false;
  const most = Math.max(1, ...filled.map(({ length }) => length));
  return Array.from({ length: most }, (_, way) =>
    filled.map((all) => all[way % all.length]!),
  ).every(
    (words) =>
      (SHOWS_NAMES.test(tool) || !words.some(isOpen)) &&
      looksAt([plain(program), ...words.map(plain)]),
  );
}

function looksAll(text: string, depth: number, given: Given): boolean {
  if (depth > 4 || text.length > 20_000) return false;
  const [script, ...lines] = read(text);
  return (
    script !== undefined &&
    lines.length === 0 &&
    script.commands.length > 0 &&
    script.commands.every((simple) => looksSimple(simple, script.subs, depth, given))
  );
}

/** Whether the line a server is given only looks, and at nothing that by its name holds a password. */
export const onlyLooks = (line: string): boolean => {
  const given: Given = new Map();
  // once more with all it sets: a loop comes round again
  const passes = () => looksAll(line, 0, given);
  return !namesSecret(line.replace(/["'\\]/g, "")) && passes() && passes();
};
