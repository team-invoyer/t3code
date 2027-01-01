// Whether a line for a live server only looks: every program in it is on the list below, with options
// that are understood. Whatever is not here is no proof of harm; it is a reason to ask the owner.
import { marks, plain, read, split, type Simple } from "./shellText.ts";

/** What can hold a password or a key, by its name. */
const SECRET =
  /(?:^|[/\s:='"])\.env(?![\w-])|(?:^|[/\s:])\.(?:ssh|aws|gnupg|netrc|pgpass|my\.cnf|npmrc|git-credentials|htpasswd|docker)(?![\w-])|\.(?:pem|key|p12|pfx|p8|kdbx)(?![\w-])|\bid_(?:rsa|dsa|ecdsa|ed25519)|shadow\b|credential|secret|passw|private.?key|api.?key|token|auth\.json|wp-config|parameters\.(?:php|ya?ml)|settings\.inc\.php|config\/(?:database|services|mail|app)\.php|config\/env\.php|\/proc\/|\/environ\b|_history\b/i;
/** A pattern that also matches names which start with a dot. */
const HIDDEN_NAMES = /(?:^|\/)\.[^/\s]*[*?[{]/;
export const namesSecret = (text: string) => SECRET.test(text) || HIDDEN_NAMES.test(text);

/** Any arguments: they print, and have no option that writes or runs. */
const PRINTERS = new Set(
  "basename cat cd cksum cmp comm cut df dirname du echo egrep expr false fgrep fold free grep groups head id join last ls lsb_release lsblk lscpu lsof md5sum nl nproc od paste printf ps pwd readlink realpath rev seq sha1sum sha256sum sleep stat strings tac tail test tr true type uname uptime vmstat w wait wc which who whoami zcat zgrep [ [[ : break continue".split(
    " ",
  ),
);
const SERVICE_READS =
  /^(?:status|is-active|is-enabled|is-failed|list-units|list-timers|list-unit-files)$/;
const GIT_READS =
  /^(?:blame|describe|diff|for-each-ref|log|ls-files|merge-base|rev-list|rev-parse|shortlog|show|status)$/;
const ARTISAN_READS =
  /^(?:about|env|event:list|horizon:(?:list|status|supervisors)|list|migrate:status|model:show|queue:failed|route:list|schedule:list|--version|-V)$/;
const REDIS_READS =
  /^(?:dbsize|exists|get|hget|hgetall|hlen|info|keys|lastsave|llen|lrange|ping|scan|scard|smembers|strlen|ttl|type|zcard|zrange)$/i;
/** They take what they print from the words that are put behind them, and nothing more. */
const FED = /^(?:basename|du|grep|ls|stat|wc)$/;
/** Set before a command, these change how it prints and not what it does. */
const HARMLESS_SET =
  /^(?:LANG|LC_\w+|TZ|COLUMNS|TERM|NO_COLOR|MYSQL_PWD|PGPASSWORD|PGCONNECT_TIMEOUT)$/;
/** These decide which program runs, or make a harmless one run another. */
const STEERS =
  /^(?:PATH|IFS|ENV|BASH\w*|SHELL\w*|PROMPT\w*|PS4|LD_\w+|DYLD_\w+|GIT\w*|\w*PAGER|LESS\w*|EDITOR|VISUAL|PHP\w*|PERL\w*|PYTHON\w*|RUBY\w*|NODE\w*|GREP\w*|HOME|CDPATH|PS[A-Z]\w*|PG\w*|MYSQL\w*)$/;
const SYSTEM_FOLDER = /^\/(?:usr\/(?:local\/)?)?s?bin\//;

/** Folders of an application that hold no settings. */
const CODE_FOLDER =
  /(?:^|\/)(?:classes|controllers|database|lib|logs?|modules|override|packages|public|resources|routes|src|storage|templates|tests|themes|vendor|views)(?:\/|$)|^(?:\.\/)?app(?:\/|$)|\/app\/\w/;

const positional = (args: ReadonlyArray<string>) => args.filter((arg) => !arg.startsWith("-"));
const every = (args: ReadonlyArray<string>, rule: RegExp) => args.every((arg) => rule.test(arg));

/** What a program is given, or `undefined` when it may do more than look. */
function looks(tool: string, args: ReadonlyArray<string>): boolean {
  const named = positional(args);
  const [first = "", second = ""] = named;
  if (/^(?:e|f|z)?grep$/.test(tool)) {
    // it reads every file below, the ones with passwords too
    const deep = args.some((arg) => /^-[a-zA-Z]*[rR]|^--(?:dereference-)?recursive/.test(arg));
    return !deep || (named.length > 1 && named.slice(1).every((at) => CODE_FOLDER.test(at)));
  }
  // `ps e` prints what every program was started with, `printf -v` sets a variable
  if (tool === "ps") return !args.some((arg) => /^-?[a-z]*E|^[a-z]*e/.test(arg));
  if (tool === "printf") return !/^-/.test(first) && args[0] !== "-v";
  if (PRINTERS.has(tool)) return true;
  if (/^php[\d.]*$/.test(tool)) {
    if (args[0] === "-l") return args.length === 2;
    if (args.length === 1) return /^-[vm]$/.test(args[0]!);
    if (args[0] !== "artisan") return false;
    return args[1] === "tinker" ? tinkers(args.slice(2)) : ARTISAN_READS.test(args[1] ?? "");
  }
  switch (tool) {
    case "set":
      return every(args, /^(?:[-+][eux]+|-o|pipefail|-euo)$/);
    case "exit":
      return every(args, /^\d+$/);
    case "read":
      return every(args, /^(?:-r|[A-Za-z_]\w*)$/) && !args.some((arg) => STEERS.test(arg));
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
      return named.length < 2 && every(args, /^-[cdiu]+$|^[^-]/);
    case "sort":
      return every(args, /^-(?:[bdfghMnRrsuVz]+|[kt].*)$|^[^-]/);
    case "find":
      return !args.some((arg) => /^-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)$/.test(arg));
    case "tree":
      return !args.includes("-o");
    case "awk":
    case "gawk":
    case "mawk": {
      const code = args.find(
        (arg, at) => !arg.startsWith("-") && !/^-[vF]$/.test(args[at - 1] ?? ""),
      );
      return (
        every(args, /^-[vF]|^[^-]/) &&
        code !== undefined &&
        !/system|getline|ENVIRON|@/.test(code) &&
        // without its texts and patterns, `>` and `|` lead the output somewhere
        !/printf?\b[^;}]*>|(?<!\|)\|(?!\|)/.test(
          code
            .replace(/"(?:\\.|[^"\\])*"/g, '""')
            .replace(/(^|[({,~!;&|]\s*)\/(?:\\.|[^/\\\n])+\//g, "$1 0"),
        )
      );
    }
    case "sed": {
      const quiet = args.includes("-n") || args.includes("-nE");
      const code = first;
      return (
        every(args, /^-(?:n|E|r|nE)$|^[^-]/) &&
        (/^s([#/|,])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gpI\d]*$/.test(code) ||
          (quiet && /^(?:\d+|\$|\/[^/\n]*\/)(?:,(?:\+?\d+|\$|\/[^/\n]*\/))?p$/.test(code)))
      );
    }
    case "jq":
      return !/\benv\b|\$ENV/.test(args.join(" "));
    case "git": {
      const from = args[0] === "-C" ? args.slice(2) : args;
      const [command = "", ...rest] = from;
      if (rest.some((arg) => /^--(?:output|ext-diff|textconv|exec)/.test(arg))) return false;
      if (command === "branch") return every(rest, /^(?:-[avr]+|--show-current|--list|--all)$/);
      if (command === "remote") return every(rest, /^(?:-v)$/);
      return GIT_READS.test(command);
    }
    case "systemctl":
      return SERVICE_READS.test(first);
    case "service":
      return named.length === 2 && second === "status";
    case "supervisorctl":
      return first === "status";
    case "journalctl":
      return !args.some((arg) =>
        /^--(?:vacuum|rotate|flush|sync|relinquish|smart|setup|update)/.test(arg),
      );
    case "crontab":
      return args.length === 1 && args[0] === "-l";
    case "nginx":
      return args.length === 1 && /^-[tvV]$/.test(args[0]!);
    case "composer":
      return /^(?:show|outdated|--version|-V)$/.test(args[0] ?? "");
    case "node":
    case "npm":
      return args.length === 1 && /^(?:-v|--version)$/.test(args[0]!);
    case "docker":
    case "podman":
      return (
        /^(?:ps|logs|images|top|port|version)$/.test(first) ||
        (first === "stats" && args.includes("--no-stream"))
      );
    case "redis-cli":
      return every(args.slice(0, args.indexOf(first)), /^-[np]$|^\d+$/) && REDIS_READS.test(first);
    case "mysql":
    case "mariadb":
    case "psql":
      return readsDatabase(tool, args, []);
    case "curl":
      return (
        every(args, /^-(?:[fsSILkv]+|m|w|o|-max-time|-fail|-silent|-head)$|^[^-]/) &&
        args.every((arg, at) => !/^-o$/.test(args[at - 1] ?? "") || arg === "/dev/null")
      );
    case "timeout":
      return /^\d+[smh]?$/.test(args[0] ?? "") && looksAt(args.slice(1));
    case "xargs": {
      const at = args.findIndex(
        (arg, index) => !arg.startsWith("-") && !/^-[nI]$/.test(args[index - 1] ?? ""),
      );
      return (
        every(args.slice(0, Math.max(at, 0)), /^-(?:[0rn]|n\d+)$|^\d+$/) &&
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

/** Calls that read, in the PHP that `tinker` is given. Any other call is one the app does not know. */
const PHP_READS = new Set(
  "addselect all array_keys array_sum array_values avg collect count date dd distinct dump each echo exists first find findmany get getcolumnlisting groupby has implode isnotempty isempty join json_encode keyby keys last latest leftjoin limit map max min now number_format oldest onlytrashed orderby orderbydesc orwhere orwherein pluck print print_r round select selectraw skip sortby sortbydesc sum table take toarray todatetimestring tojson tosql unique value values var_dump where wherebetween wheredate wheredoesnthave wherehas wherein wheremonth wherenotin wherenotnull wherenull whereraw whereyear with withcount withtrashed fn function foreach if".split(
    " ",
  ),
);

/** `tinker --execute='…'` with code that only asks the database. */
function tinkers(args: ReadonlyArray<string>): boolean {
  const code = args[0]?.startsWith("--execute=")
    ? args[0].slice("--execute=".length)
    : args[0] === "--execute"
      ? args[1]
      : undefined;
  if (code === undefined || args.length > (args[0] === "--execute" ? 2 : 1)) return false;
  const held: Array<string> = [];
  const text = code.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/gs, (string) => {
    held.push(string);
    return "''";
  });
  return (
    !/['"]|`|<<<|\bnew\b|\binclude|\brequire|\bunset\b|->\s*[$\w]+\s*(?:\[[^\]]*\]\s*)?(?:[-+*/.?|&%^]|\?\?)?=(?![=>])|\+\+|--|->\s*[${]|::\s*[${]|\b(?:map|each|first)\s*\((?!\s*(?:\)|fn\b|function\b))|\$\w+\s*\(|\)\s*\(|\]\s*\(/.test(
      text.replaceAll("''", "0"),
    ) &&
    [...text.matchAll(/([A-Za-z_]\w*)\s*\(/g)].every(([, name]) =>
      PHP_READS.has(name!.toLowerCase()),
    ) &&
    // `"{$x->delete()}"` is code again
    !held.some(
      (string) => SQL_WRITES.test(string) || (string.startsWith('"') && /[{$]/.test(string)),
    )
  );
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

/** SQL that only asks: each statement starts as a question, and no word in it changes anything. */
export function readsSql(sql: string): boolean {
  const statements = sql
    .replace(/--[^\n]*|\/\*(?!!)[\s\S]*?\*\//g, " ")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  return (
    statements.length > 0 &&
    statements.every((statement) => {
      // psql's own: `\d`, `\dt public.*`
      if (/^\\(?:d\w*\+?|l\+?)(?:[ \t]+[\w.*"]+)?$/.test(statement)) return true;
      if (statement.includes("\\")) return false;
      // what stands in quotes is a value: `where event = 'update'`
      const words = statement.replace(/'(?:[^'\\]|'')*'/g, "''");
      if (/^show\b/i.test(words)) return true;
      return (
        /^(?:select|explain|desc(?:ribe)?|table|values|with)\b/i.test(words) &&
        !SQL_WRITES.test(words) &&
        // a function of the database's own can do anything
        [...words.matchAll(/([\w$"`.]+)\s*\(/g)].every(([, name]) =>
          SQL_READS.has(name!.toLowerCase()),
        )
      );
    })
  );
}

const DUMPS = /^(?:mysqldump|mariadb-dump|mysqlshow|pg_dump|pg_isready)$/;
/** Their options that take the word behind them. */
const DATABASE_VALUES =
  /^(?:-[hPpUuDdSFRTv]|--(?:host|port|user(?:name)?|database|dbname|socket))$/;
const DATABASE_CODE = /^(?:-\w*[ec]|--(?:execute|command))$/;
/** psql's letters take their value behind them, mysql's `-p` never does. */
const ATTACHED = /^(?:-[A-Za-z]+|-[hPpUuDdS].+|--[\w-]+(?:=.*)?)$/s;

/** A database client that only asks. What it reads on its input has to be written out. */
export function readsDatabase(
  tool: string,
  args: ReadonlyArray<string>,
  inputs: ReadonlyArray<string>,
): boolean {
  if (
    args.some((arg) =>
      /^(?:-[fo]$|-[fo][^=]|--(?:file|output|init-command|tab|result-file|log-file|flush|delete|set|variable|login-path|defaults))/.test(
        arg,
      ),
    )
  )
    return false;
  if (DUMPS.test(tool)) return true;
  if (!/^(?:mysql|mariadb|psql)$/.test(tool)) return false;
  const code: Array<string> = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    const written = /^(?:--(?:execute|command)=|-e)(.+)$/s.exec(arg);
    if (written !== null) code.push(written[1]!);
    else if (DATABASE_CODE.test(arg)) code.push(args[++at] ?? "");
    else if (DATABASE_VALUES.test(arg) && !(arg === "-p" && tool !== "psql")) at += 1;
    else if (arg.startsWith("-") && !ATTACHED.test(arg)) return false;
  }
  const texts = code.length > 0 ? code : inputs;
  return texts.length > 0 && texts.every(readsSql);
}

/** What a `$(…)` in a word may end with: programs that give a name or a number, and put together none. */
const NAMES_FILES =
  /^(?:basename|cat|cut|date|dirname|find|git|grep|head|hostname|ls|nproc|pwd|readlink|realpath|seq|sort|stat|tail|uname|wc|which|whoami)$/;

/** A list of names that can hold `.env` without saying so: `$(ls -a | grep nv)`, `$(find . -name '*nv')`. */
const findsHidden = (text: string) =>
  /\bls\b[^|;&]*\s-[a-zA-Z]*[aAf]/.test(text) ||
  (/\bfind\b/.test(text) && !/-i?name\s+\S*\.\w+/.test(text));

/** What each variable was given in the line; one that is not here holds what only the run says. */
type Given = Map<string, ReadonlyArray<string>>;
const MAX_WAYS = 64;

/** A word with its variables filled in, in every way the line allows. */
function ways(word: string, given: Given): ReadonlyArray<string> {
  let found: ReadonlyArray<string> = [word];
  for (const [name, values] of given) {
    const variable = new RegExp(`[$\\u0003](?:${name}(?!\\w)|\\{${name}\\})`, "g");
    found = found.flatMap((one) =>
      variable.test(one)
        ? values.map((value) =>
            // an unquoted value is split at its spaces, so it is not one word
            one.replace(variable, (used) =>
              used.startsWith("\u0003") && /\s/.test(value) ? used : value,
            ),
          )
        : [one],
    );
    if (found.length > MAX_WAYS) return [word];
  }
  return found;
}
/** The run still puts something in. */
const isOpen = (word: string) => /[$\u0000\u0003]/.test(word);

/** Where a word that only the run knows can be no option that does more. */
const mayBeOpen = (tool: string, args: ReadonlyArray<string>, at: number) =>
  PRINTERS.has(tool) ||
  /grep$/.test(tool) ||
  (tool === "git" && args[at - 1] === "-C") ||
  (/^php[\d.]*$/.test(tool) && args[0] === "-l") ||
  // what follows its program are files
  (/awk$/.test(tool) &&
    args
      .slice(0, at)
      .some((arg, i, all) => /^[^-]/.test(arg) && !/^-[vF]$/.test(all[i - 1] ?? "")));

function looksSimple(
  simple: Simple,
  subs: ReadonlyArray<string>,
  depth: number,
  given: Given,
): boolean {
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
  if (
    assigned.some(({ name }) => (command.length > 0 ? !HARMLESS_SET.test(name) : STEERS.test(name)))
  )
    return false;
  const inWords = [...simple.words, ...targets].flatMap(marks);
  for (const mark of inWords) {
    const last = read(subs[mark]!)[0]?.commands.at(-1);
    if (!NAMES_FILES.test(split(last?.words ?? []).command[0] ?? "")) return false;
    if (findsHidden(subs[mark]!)) return false;
  }
  for (const mark of [...inWords, ...simple.bodies.flatMap(marks)])
    if (!looksAll(subs[mark]!, depth + 1, new Map(given))) return false;
  for (const word of [...simple.words, ...targets])
    for (const way of ways(word, given))
      // `{.en,x}v` is several names
      // and what `${x:-y}` is, only the run says
      if (
        /[$\u0003]\{(?!\w+\})/.test(way) ||
        namesSecret(plain(way)) ||
        /^[^\s{]*\{[^\s{}]*,[^\s{}]*\}\S*$/.test(way)
      )
        return false;
  for (const { name, adds, value } of assigned) {
    const values = ways(value, given);
    const before = given.get(name) ?? [];
    keep(name, adds ? before.flatMap((one) => values.map((more) => one + more)) : values);
  }
  const [program = "", ...args] = command;
  if (program === "") return true;
  if (isOpen(program)) return false;
  if (program === "for") {
    const [name = "", word, ...list] = args;
    keep(
      name,
      list.flatMap((one) => ways(one, given)),
    );
    return word === "in" && !STEERS.test(name);
  }
  if (program === "read") for (const name of args) given.delete(name);
  const tool = plain(program).replace(SYSTEM_FOLDER, "");
  // each word can stand for several; what is understood has to hold for all of them
  const filled = args.map((arg) => ways(arg, given));
  if (filled.filter(({ length }) => length > 1).length > 1) return false;
  const most = Math.max(1, ...filled.map(({ length }) => length));
  return Array.from({ length: most }, (_, way) =>
    filled.map((all) => all[way % all.length]!),
  ).every(
    (words) =>
      words.every((word, at) => !isOpen(word) || mayBeOpen(tool, words.map(plain), at)) &&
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
