// What a command deletes in a database on this Mac. A test database is one that says so by its name
// or its file, or one that carries the chat's ticket in its name. That the chat ran `createdb` is no
// sign: it fails when the owner has one of that name. For any other one the owner is asked first.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- looks at the settings of a framework, as the rest of the gate looks at the disk.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a command's text; no IO.
import * as NodePath from "node:path";

import { isCut, optionsOf, plain, withoutValues, type WorkRoots } from "./shellText.ts";

const TEST_WORD =
  /(?:^|[^a-z])(?:tests?|testing|testdb|tmp|temp|e2e|ci|scratch|sandbox|fixtures?|throwaway)\d*(?:[^a-z]|$)/i;
const CLIENTS = /^(?:mysql|mariadb|psql|sqlite3|mongosh|mongo|redis-cli|valkey-cli)$/;
/** Given no text, these take the word behind them. */
const VALUES: Readonly<Record<string, RegExp>> = {
  mysql: /^(?:-[uhPeDS]|--(?:host|port|user|execute|database|socket|protocol))$/,
  psql: /^(?:-\w*[hpUdcfvoFPRT]|--(?:host|port|username|dbname|command|file|set|output))$/,
  other: /^(?:-[hpnadu]|--(?:host|port|username|password|eval|file|user))$/,
};

const REST_OF_TEXT = { "'": /(?:[^'\\]|\\[\s\S])*'/y, '"': /(?:[^"\\]|\\[\s\S])*"/y };
/** SQL without its comments. What stays open is kept as it is, and nothing is searched for its end twice. */
function withoutComments(sql: string): string {
  const open = new Set<string>();
  let text = "";
  let from = 0;
  const marks = /['"]|--(?=\s|$)|\/\*(?!!)/g;
  for (let mark = marks.exec(sql); mark !== null; mark = marks.exec(sql)) {
    const [what] = mark;
    if (what === "'" || what === '"') {
      if (open.has(what)) continue;
      const rest = REST_OF_TEXT[what];
      rest.lastIndex = marks.lastIndex;
      if (rest.test(sql)) marks.lastIndex = rest.lastIndex;
      else open.add(what);
      continue;
    }
    const end = sql.indexOf(what === "--" ? "\n" : "*/", marks.lastIndex);
    if (end < 0 && what !== "--") break;
    text += `${sql.slice(from, mark.index)} `;
    from = end < 0 ? sql.length : what === "--" ? end : end + 2;
    marks.lastIndex = from;
  }
  return text + sql.slice(from);
}
/** Each statement by itself: what one of them names says nothing of the next. */
function statementsOf(sql: string): ReadonlyArray<string> {
  const text = withoutComments(sql);
  const ends = [...text.matchAll(/\bdelimiter\s+(\S+)/gi)].map(([, end]) => end!);
  return ends.reduce<ReadonlyArray<string>>(
    (parts, end) => parts.flatMap((part) => part.split(end)),
    text.split(/;|\\g\b|\n(?=[^\S\n]*(?:use\b|\\|\.))/i),
  );
}

const NAME = String.raw`["'\`]?[\w$-]+["'\`]?(?:\s*\.\s*["'\`]?[\w$-]+["'\`]?)?`;
const NAMES = String.raw`(?:\s+if\s+exists)?(?:\s+only)?\s*((?:${NAME}(?:\s*,\s*${NAME})*)?)`;
const TABLES = new RegExp(
  String.raw`\b(?:drop\s+table|truncate(?:\s+table)?|(alter)\s+table)\b${NAMES}`,
  "gi",
);
const DELETES = new RegExp(String.raw`^delete\b([\s\S]*?)\bfrom\b${NAMES}([\s\S]*)$`, "i");
const DROPS_PART =
  /\bdrop\s+(?!(?:constraint|index|key|primary|foreign|check|default|not|expression|identity)\b)/i;
/** A condition, other than one that is always true. */
const OF_SOME = /\bwhere\b(?! ?\(? ?(?:true|1) ?(?:= ?1)? ?\)? ?["')]* ?$)/i;

/** What one statement deletes: the databases it names, or `null` for data in the one it is connected to. */
function lostBy(statement: string, isSchema = false): ReadonlyArray<string | null> {
  const found: Array<string | null> = [];
  for (const [, kind, name] of statement.matchAll(
    /\bdrop\s+(database|schema)\s+(?:if\s+exists\s+)?["'`]?([\w$.-]+)/gi,
  ))
    // in PostgreSQL a schema is a part of the database
    found.push(isSchema && /schema/i.test(kind!) ? null : name!);
  // `drop table shop.orders` names the database itself
  const ofTables = (names: string) =>
    (names.trim() === "" ? [""] : names.split(",")).map((name) => {
      const [, database] = /^\s*["'`]?([\w$-]+)["'`]?\s*\./.exec(name) ?? [];
      return isSchema ? null : (database ?? null);
    });
  const altered = statement.search(/\balter\s+table\b/i);
  const dropsPart = altered >= 0 && DROPS_PART.test(statement.slice(altered));
  for (const [, alters, names] of statement.matchAll(TABLES))
    if (alters === undefined || dropsPart) found.push(...ofTables(names!));
  if (/\bdrop\s+(?:owned|tablespace|materialized)\b/i.test(statement)) found.push(null);
  for (const part of statement.split(/(?=\bdelete\b)/i)) {
    const [, of, names, rest] = DELETES.exec(part) ?? [];
    if (rest === undefined || OF_SOME.test(rest.replace(/\s+/g, " "))) continue;
    // `delete a from test.b join a`: what is deleted stands before the `from`
    const first = of!.replace(/\b(?:low_priority|quick|ignore)\b/gi, "").trim();
    found.push(...ofTables(names!), ...(first === "" ? [] : ofTables(first)));
  }
  return found;
}

const MONGO =
  /\bdrop(?:Database|Collection|Indexes)?\s*\(|\b(?:deleteMany|remove)\s*\(\s*(?:\{\s*\}\s*)?\)/;
/** Ways in which a framework empties the database its settings name. */
const EMPTIES: ReadonlyArray<readonly [program: RegExp, told: RegExp]> = [
  [
    /^(?:artisan|php[\d.]*)$/,
    /^(?:\S*artisan )?(?:migrate:(?:fresh|refresh|reset|rollback)|db:wipe)\b/,
  ],
  [/^(?:console|php[\d.]*|symfony)$/, /^(?:\S*console )?doctrine:(?:database|schema):drop\b/],
  [
    /^(?:rails|rake|bundle|bin\/rails)$/,
    /\bdb:(?:drop|reset|purge|setup|rollback|migrate:reset|schema:load)\b/,
  ],
  [
    /^(?:prisma|npx|pnpm|yarn|bunx)$/,
    /(?:^|\bprisma )(?:migrate reset|db push\b.*--(?:force-reset|accept-data-loss))/,
  ],
  [
    /^(?:sequelize|sequelize-cli|typeorm|npx|pnpm|yarn)$/,
    /(?:^|\bsequelize(?:-cli)? |\btypeorm )(?:db|schema):drop\b/,
  ],
  [
    /^(?:python[\d.]*|manage\.py|django-admin)$/,
    /^(?:\S*manage\.py )?(?:flush|reset_db|sqlflush)\b/,
  ],
  [/^wp$/, /^db (?:reset|drop|clean)\b/],
  [/^drush$/, /^(?:@\S+ )?sql[:-]drop\b/],
  [/^(?:sqlx|diesel|dbmate)$/, /^(?:database |db )?(?:drop|reset)\b/],
];

export interface DatabaseLoss {
  /** The database, or `undefined` when the command does not say which. */
  readonly name: string | undefined;
  /** The statement that deletes it, where there is one to show. */
  readonly by?: string | undefined;
  /** Nobody can tell beforehand what it runs. */
  readonly isUnseen?: boolean;
}

/** Programs that hand SQL to the database of their settings, and what they are told for that. */
const DATABASE_SHELLS: ReadonlyArray<readonly [program: RegExp, told: RegExp]> = [
  [/^db:(?:shell|import)$/, /^/],
  [/^(?:artisan|php[\d.]*)$/, /^(?:\S*artisan )?db(?: |$)/],
  [/^(?:console|php[\d.]*|symfony)$/, /^(?:\S*console )?(?:dbal:run-sql|doctrine:query:sql)\b/],
  [/^(?:python[\d.]*|manage\.py|django-admin)$/, /^(?:\S*manage\.py )?dbshell\b/],
  [/^rails$/, /^(?:db|dbconsole)(?: |$)/],
  [/^wp$/, /^db (?:query|cli)\b/],
  [/^drush$/, /^(?:@\S+ )?(?:sql[:-](?:cli|query|connect)|sqlc|sqlq)\b/],
  [/^(?:prisma|npx|pnpm|yarn|bunx)$/, /(?:^|\bprisma )db execute\b/],
];
const isShell = (tool: string, args: ReadonlyArray<string>) => {
  const does = [args.filter((arg) => !arg.startsWith("-")), withoutValues(args)];
  return DATABASE_SHELLS.some(
    ([program, has]) => program.test(tool) && does.some((told) => has.test(told.join(" "))),
  );
};
/** Whether a runner starts nothing but a client of a database: `lerd db:shell`, `docker exec db mysql`. */
export const isDatabaseShell = (tool: string, args: ReadonlyArray<string>) =>
  isShell(tool, args) ||
  (tool === "lerd" && /^db(?::shell|$)/.test(args[0] ?? "")) ||
  (/^(?:docker|podman|sail|ddev|lando|docker-compose|podman-compose|nerdctl)$/.test(tool) &&
    args.some((arg) => CLIENTS.test(arg)));
/** One line of a statement, for the card. */
const shown = (statement: string) => {
  const line = statement.replace(/\s+/g, " ").trim();
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
};

const isThere = (folder: string, file: string) => NodeFS.existsSync(NodePath.join(folder, file));
/** The database `.env.testing` names. Without that file Laravel and Symfony take the project's own settings. */
function testingDatabase(folder: string): string | undefined {
  try {
    const text = NodeFS.readFileSync(NodePath.join(folder, ".env.testing"), "utf8");
    const valueOf = (name: string) =>
      new RegExp(
        String.raw`^[^\S\n]*(?:export\s+)?(?:${name})[^\S\n]*=[^\S\n]*(["']?)([^\n"'#]+)\1`,
        "m",
      )
        .exec(text)?.[2]
        ?.trim();
    const url = valueOf("DB_URL|DATABASE_URL");
    return url === undefined ? valueOf("DB_DATABASE") : url.split("?")[0]!.split("/").at(-1);
  } catch {
    return undefined;
  }
}

/** They take a command's name cut short: `migrate:fr`, `d:d:d`. */
const NAMED = [
  "migrate:fresh",
  "migrate:refresh",
  "migrate:reset",
  "migrate:rollback",
  "db:wipe",
  "doctrine:database:drop",
  "doctrine:schema:drop",
];
const inFull = (word: string) => {
  const parts = word.split(":");
  const isOf = (name: string) => {
    const full = name.split(":");
    return (
      full.length === parts.length &&
      parts.every((part, at) => part !== "" && full[at]!.startsWith(part))
    );
  };
  return (parts.length > 1 ? NAMED.find(isOf) : undefined) ?? word;
};

/** Whether a database says by its name that it is for tests, or for the chat's ticket. */
const isTest = (name: string, where: WorkRoots) => {
  if (name === ":memory:") return true;
  const code = where.own?.ticket?.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const lower = name.toLowerCase();
  return (
    TEST_WORD.test(name) ||
    (code !== undefined &&
      code !== "" &&
      new RegExp(`(?:^|[^a-z0-9])${code}(?:[^0-9]|$)`).test(lower))
  );
};

/** The data a command deletes that no test owns, or `undefined`. */
export function deletesData(
  tool: string,
  args: ReadonlyArray<string>,
  input: {
    readonly where: WorkRoots;
    /** What it reads, as far as that is written out. */
    readonly inputs: ReadonlyArray<string>;
    /** It reads more than is written out: a file, or another program's output. */
    readonly reads: boolean;
    /** What stands in a file the client is told to run. */
    readonly textOf: (file: string) => string | undefined;
    /** Where a file of this name lies, when that is one of the chat's own folders. */
    readonly isOwnFile: (file: string) => boolean;
    /** The folder it runs in, or that of the `artisan` it is. */
    readonly folder: string | undefined;
    /** `PGDATABASE=x`, `DB_DATABASE=x` on the line or before it. */
    readonly set: (name: string) => string | undefined;
  },
): DatabaseLoss | undefined {
  const { where, inputs, reads, isOwnFile, set, textOf } = input;
  const judge = (names: ReadonlyArray<string | undefined>) => {
    const left = names.find((name) => name === undefined || !isTest(name, where));
    return names.some((name) => name === undefined || name === left) ? { name: left } : undefined;
  };
  const judgeEach = (found: ReadonlyArray<DatabaseLoss>) =>
    found.find(({ name }) => name === undefined || !isTest(name, where));
  const from = args.findIndex((arg) => /(?:^|\/)(?:artisan|console|manage\.py)$/.test(arg));
  const ended = args.indexOf("--");
  const told = args.slice(Math.max(from, 0), ended > from ? ended : undefined);
  // the command is the first word that is no option, wherever the options stand
  const words = told.filter((arg) => !arg.startsWith("-")).map(inFull);
  const does = [told.join(" "), words.join(" "), withoutValues(told).map(inFull).join(" ")];
  if (
    EMPTIES.some(
      ([program, empties]) => program.test(tool) && does.some((text) => empties.test(text)),
    )
  ) {
    /** What an option is given, where it stands as a word of its own. */
    const valuesOf = (option: string) =>
      told.flatMap((arg, at) =>
        arg === option
          ? [told[at + 1] ?? ""]
          : arg.startsWith(`${option}=`)
            ? [arg.slice(option.length + 1)]
            : [],
      );
    const places = valuesOf("--env");
    if (told.includes("--pretend") || told.includes("--help")) return undefined;
    // only Laravel reads it by itself
    const isLaravel = tool === "artisan" || /(?:^|\/)artisan$/.test(args[from] ?? "");
    const named = isLaravel ? set("DB_DATABASE") : undefined;
    if (/^(?:artisan|php[\d.]*|console|symfony)$/.test(tool)) {
      const program = from < 0 ? "." : NodePath.dirname(args[from]!);
      // `bin/console` stands one folder below the project
      const home = /(?:^|\/)console$/.test(args[from] ?? "") ? NodePath.dirname(program) : program;
      const folder = input.folder === undefined ? undefined : NodePath.resolve(input.folder, home);
      // with its settings cached, Laravel reads neither a file nor a variable
      if (isLaravel && folder !== undefined && isThere(folder, "bootstrap/cache/config.php"))
        return judge([undefined]);
      if (places.length > 0 && places.every((place) => place === "testing"))
        return judge([named ?? (folder === undefined ? undefined : testingDatabase(folder))]);
    }
    return judge([valuesOf("--database").at(-1) ?? named]);
  }
  const values = VALUES[tool === "mariadb" ? "mysql" : tool] ?? VALUES.other!;
  const given = args.filter((arg, at) => !arg.startsWith("-") && !values.test(args[at - 1] ?? ""));
  if (tool === "dropdb") {
    const isValue = /^(?:-\w*[hpU]|--(?:host|port|username|maintenance-db))$/;
    const dropped = args.filter(
      (arg, at) => !arg.startsWith("-") && !isValue.test(args[at - 1] ?? ""),
    );
    return judge(dropped.length === 0 ? [undefined] : dropped);
  }
  if (/^(?:mysql|mariadb)admin$|^mariadb-admin$/.test(tool)) {
    // it takes several commands, and their names cut short
    const dropped = given.flatMap((word, at) => (/^dro?p?$/i.test(word) ? [given[at + 1]] : []));
    return dropped.length === 0 ? undefined : judge(dropped);
  }
  if (/^redis-cli$|^valkey-cli$/.test(tool)) {
    const text = [...args, ...inputs].join(" ");
    return /\bflush(?:all|db)\b/i.test(text) ? judge([undefined]) : undefined;
  }
  const option = (pattern: RegExp) => {
    // the last one counts
    const at = args.findLastIndex((arg) => pattern.test(arg));
    if (at < 0) return undefined;
    return pattern.exec(args[at]!)![1] || args[at + 1];
  };
  const url = args.find((arg) => /^\w+(?:\+\w+)?:\/\//.test(arg));
  const connected =
    option(
      tool === "psql" || tool === "pg_restore"
        ? /^(?:-[^-cdfFhLopPRTUv]*d|--d[bname]*=?)(.*)$/s
        : /^(?:-D|--database=?)(.*)$/s,
    ) ?? given.find((arg) => !arg.includes("://"));
  /** `dbname=shop host=x` */
  const settings = /=/.test(connected ?? "") ? connected : undefined;
  const database =
    (url === undefined
      ? settings === undefined
        ? connected
        : /(?:^|\s)dbname\s*=\s*'?([^\s']+)/.exec(settings)?.[1]
      : (/[?&]dbname=([^&]+)/.exec(url)?.[1] ??
        /^[^?]*\/([^/?]+)(?:\?|$)/.exec(url.replace("://", ""))?.[1])) ??
    (/^(?:psql|pg_restore)$/.test(tool) ? set("PGDATABASE") : undefined);
  const isSqlite = tool === "sqlite3";
  const one = (name: string | undefined) =>
    isSqlite && name !== undefined && (name === ":memory:" || isOwnFile(name)) ? "test" : name;
  if (tool === "pg_restore")
    return args.some((arg) => /^-(?=\w*c)\w*$/.test(arg) || isCut(arg, "--clean"))
      ? judge([one(database)])
      : undefined;
  if (/^(?:mysqlimport|mariadb-import)$/.test(tool))
    return args.some((arg) => /^-[a-zA-Z]*d/.test(arg) || isCut(arg, "--delete"))
      ? judge([one(database)])
      : undefined;
  const isShellOf = isShell(tool, args);
  if (!CLIENTS.test(tool) && !isShellOf) return undefined;
  if (isShellOf && told.includes("--help")) return undefined;
  const isPostgres =
    tool === "psql" || (isShellOf && args.some((arg) => /postgres|pgsql/.test(arg)));
  /** Files it is told to run, whole: `psql -f a.sql`. */
  const files =
    tool === "db:import"
      ? given.slice(0, 1)
      : tool === "psql" || /^(?:prisma|npx|pnpm|yarn|bunx|drush)$/.test(tool)
        ? optionsOf(args, "hpUdcfvoFPRTL", (long) => isCut(long, "--file")).flatMap(
            ({ option, value }) => (option === "-f" || isCut(option, "--file") ? [value] : []),
          )
        : [];
  const texts = [...args, ...inputs].map(plain);
  if (/^mongo(?:sh)?$/.test(tool)) {
    if (!texts.some((text) => MONGO.test(text))) return undefined;
    // the script can go to another one
    const others = [
      ...texts
        .join("\n")
        .matchAll(
          /\b(?:getSiblingDB|getDB|connect)\s*\(\s*(?:["']([^"']+)["'])?|^[ \t]*use\s+(\S+)/gm,
        ),
    ].map(([, called, used]) => called?.split("/").at(-1) ?? used);
    return judge([one(database), ...others]);
  }
  const first = isShellOf
    ? (option(/^(?:-d|--database=?)(.*)$/s) ??
      (/^(?:artisan|php[\d.]*)$/.test(tool) ? set("DB_DATABASE") : undefined))
    : one(database);
  let here = first;
  /** SQLite: other files by the names they are given. */
  const attached = new Map<string, string | undefined>([["temp", "test"]]);
  const lost: Array<DatabaseLoss> = [];
  const unseen = () => lost.push({ name: here, isUnseen: true });
  const follow = (text: string, depth = 0): void => {
    for (const statement of statementsOf(text)) judgeOne(statement, depth);
  };
  /** A file of SQL is what stands in it. */
  const followFile = (file: string, depth: number) => {
    const text = depth > 5 ? undefined : textOf(file.replace(/^["']|["']$/g, ""));
    if (text === undefined) unseen();
    else follow(text, depth + 1);
  };
  const judgeOne = (statement: string, depth: number) => {
    // `use x`, `\c x` and `.open x` lead what follows to another one
    const [, led] =
      /^[\s"']*(?:use|\\c(?:onnect)?|\.open)\s+["'`]?([^\s"'`]+)/i.exec(statement) ?? [];
    if (led !== undefined) here = one(led);
    const [, file, as] =
      /\battach\s+(?:database\s+)?["']?([^\s"']+)["']?\s+as\s+["'`]?(\w+)/i.exec(statement) ?? [];
    if (isSqlite && as !== undefined) attached.set(as.toLowerCase(), one(file));
    for (const name of lostBy(statement, isPostgres))
      lost.push({
        name:
          name === null || (isSqlite && /^main$/i.test(name))
            ? here
            : isSqlite
              ? attached.get(name.toLowerCase())
              : name,
        by: shown(statement),
      });
    const ran =
      /(?:^|\n)(?:[^\S\n]|["'])*(?:-\w*e|--(?:execute|init-command)=)?(?:source|\.read)\s+(\S+)|\\(?:ir?|\.)\s+(\S+)/i.exec(
        statement,
      );
    if (ran !== null) followFile(ran[1] ?? ran[2]!, depth);
    // it runs what a query answers, or brings back a whole database
    if (/\\gexec\b|(?:^|\n)(?:[^\S\n]|["'])*\.restore\s/.test(statement)) unseen();
  };
  if (tool === "db:import" && args.includes("--fresh")) lost.push({ name: first });
  for (const text of texts) follow(text);
  for (const file of files) if (file !== "-") followFile(file, 0);
  // SQL that only the run knows: `-e "$(cat a.sql)"`
  const isHidden = args.some(
    (arg, at) =>
      /^\$\{?\w*\}?$/.test(arg) && /^(?:-\w*[ec]|--(?:execute|command))$/.test(args[at - 1] ?? ""),
  );
  if (reads || isHidden)
    lost.push({ name: first ?? here, isUnseen: true }, { name: here, isUnseen: true });
  return judgeEach(lost);
}

/** A call that runs the SQL it is given, in Python, Node and PHP. */
const RUNS_SQL =
  /\b(?:execute\w*|query\w*|exec|statement|unprepared|raw|\$executeRaw\w*)\s*\(\s*[rbfu]{0,2}(['"`]{1,3})((?:\\[\s\S]|(?!\1)[^\\])*)\1/g;
const PHP_DELETES =
  /(?:::|->)(?:truncate|forceDelete)\(|\bDB::table\((?:[^()]|\([^()]*\))*\)->delete\(|::query\(\)->(?:forceD|d)elete\(|\bSchema::(?:drop|dropIfExists|dropAllTables)\(|\bArtisan::call\(\s*['"](?:migrate:(?:fresh|refresh|reset|rollback)|db:wipe)/i;
const CODE_DELETES = /\b(?:dropDatabase|flushall|flushdb)\s*\(|\.deleteMany\(\s*(?:\{\s*\}\s*)?\)/i;
/** A call that connects somewhere, or says to what: its arguments name the database. */
const CONNECTS =
  /\b(?:new\s+\\?(?:PDO|Client|Pool|Database\w*|SQLite3|mysqli|MongoClient|Redis)|connect|createConnection|createPool|create_engine|mysqli_connect|MongoClient|putenv|config)\s*\(((?:[^()]|\([^()]*\))*)\)/g;
const NAMES_DATABASE =
  /(?:\bdbname=|DB_DATABASE=|\b(?:database|dbname|db)['"]?\s*(?:=>|=|:)\s*['"]|\w:\/\/[^\s'"/]+\/)([\w.-]+)|['"](?:sqlite:\/*)?([\w./~-]*\.(?:sqlite3?|db)|:memory:)['"]/g;
const COMMENTS = /\/\*[\s\S]*?\*\/|(?<![:\w'"])(?:\/\/|#)[^\n]*/g;
const LINE_COMMENTS = /(?<![:\w'"])(?:\/\/|#)[^\n]*/g;
/** Behind the last end of a comment none is looked for. */
const withoutNotes = (code: string) => {
  const end = code.lastIndexOf("*/") + 2;
  return end < 2
    ? code.replace(LINE_COMMENTS, " ")
    : code.slice(0, end).replace(COMMENTS, " ") + code.slice(end).replace(LINE_COMMENTS, " ");
};

/** A framework deletes where its settings say, wherever else the code connects. */
const SETS = /^(?:config|putenv)\b/;
/** Whether every connection the code makes names a test database. A name that stands elsewhere says nothing. */
function connectsToTest(code: string, where: WorkRoots, isFramework: boolean): boolean {
  const calls = [...withoutNotes(code).matchAll(CONNECTS)];
  return (
    calls.some(([call]) => !isFramework || SETS.test(call)) &&
    calls.every(([, args]) => {
      const names = [...args!.matchAll(NAMES_DATABASE)].map(([, name, file]) => name ?? file!);
      return names.length > 0 && names.every((name) => name === ":memory:" || isTest(name, where));
    })
  );
}

/** Inline code that visibly deletes data, for a database it does not show to be a test. */
export function codeDeletesData(code: string, isPhp: boolean, where: WorkRoots): boolean {
  const lost = [...code.matchAll(RUNS_SQL)]
    // `->` is PHP: in another language that is the text of a file it writes
    .filter(({ index }) => isPhp || code.slice(index - 2, index) !== "->")
    // the text can go on behind it: `'DELETE FROM ' . $table . ' WHERE …'`
    .flatMap((call) =>
      statementsOf(`${call[2]}${/^[^;]*/.exec(code.slice(call.index + call[0].length))![0]}`),
    )
    .flatMap((statement) => lostBy(statement))
    .filter((name) => name === null || !isTest(name, where));
  const byFramework = isPhp && PHP_DELETES.test(code);
  if (lost.length === 0 && !CODE_DELETES.test(code) && !byFramework) return false;
  // in MySQL a name before the dot is another database than the one it is connected to
  const isNamed = /mysql|maria/i.test(code) && lost.some((name) => name !== null);
  return isNamed || !connectsToTest(code, where, byFramework);
}
