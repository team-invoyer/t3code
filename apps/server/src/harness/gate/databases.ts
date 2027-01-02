// What a command deletes in a database on this Mac. A test database is one that says so by its name
// or its file, or one that carries the chat's ticket in its name. That the chat ran `createdb` is no
// sign: it fails when the owner has one of that name. For any other one the owner is asked first.
import { isCut, plain, type WorkRoots } from "./shellText.ts";

const TEST_WORD =
  /(?:^|[^a-z])(?:tests?|testing|testdb|tmp|temp|e2e|ci|scratch|sandbox|fixtures?|throwaway)\d*(?:[^a-z]|$)/i;
const CLIENTS = /^(?:mysql|mariadb|psql|sqlite3|mongosh|mongo|redis-cli|valkey-cli)$/;
/** Given no text, these take the word behind them. */
const VALUES: Readonly<Record<string, RegExp>> = {
  mysql: /^(?:-[uhPeDS]|--(?:host|port|user|execute|database|socket|protocol))$/,
  psql: /^(?:-\w*[hpUdcfvoFPRT]|--(?:host|port|username|dbname|command|file|set|output))$/,
  other: /^(?:-[hpnadu]|--(?:host|port|username|password|eval|file|user))$/,
};

/** What a line of SQL deletes: the databases it names, or `null` for data in the one it is connected to. */
function deletedBy(sql: string, isSchema = false): ReadonlyArray<string | null> {
  const text = sql.replace(/--[^\n]*|\/\*(?!!)[\s\S]*?\*\//g, " ");
  const found: Array<string | null> = [];
  for (const [, name] of text.matchAll(
    /\bdrop\s+(?:database|schema)\s+(?:if\s+exists\s+)?["'`]?([\w$.-]+)/gi,
  ))
    found.push(name!);
  const rest =
    /\bdrop\s+(?:table|column|owned|tablespace|materialized)\b|\btruncate\b|\balter\s+table\b[^;]*\bdrop\s+(?!(?:constraint|index|key|primary|foreign|check|default|not|expression|identity)\b)/i;
  const all = text
    .split(";")
    .some(
      (statement) =>
        /\bdelete\b[\s\S]*\bfrom\b/i.test(statement) &&
        !/\bwhere\b(?!\s*(?:\(?\s*(?:true|1)\s*(?:=\s*1)?\s*\)?)\s*["')]*\s*$)/i.test(statement),
    );
  if (rest.test(text) || all) {
    // `drop table shop.orders` names the database itself
    const named = [
      ...text.matchAll(
        /\b(?:table|truncate|from)\s+(?:if\s+exists\s+)?["'`]?([\w$-]+)["'`]?\.["'`]?\w/gi,
      ),
    ].map(([, name]) => name!);
    found.push(...(named.length > 0 && !isSchema ? named : [null]));
  }
  return found;
}

const MONGO =
  /\bdrop(?:Database|Collection|Indexes)?\s*\(|\b(?:deleteMany|remove)\s*\(\s*(?:\{\s*\})?\s*\)/;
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
    /\bprisma (?:migrate reset|db push\b.*--(?:force-reset|accept-data-loss))/,
  ],
  [
    /^(?:sequelize|typeorm|npx|pnpm|yarn)$/,
    /\b(?:sequelize(?:-cli)? db:drop|typeorm schema:drop)\b/,
  ],
  [
    /^(?:python[\d.]*|manage\.py|django-admin)$/,
    /^(?:\S*manage\.py )?(?:flush|reset_db|sqlflush)\b/,
  ],
  [/^wp$/, /^db (?:reset|drop|clean)\b/],
  [/^drush$/, /^sql[:-]drop\b/],
  [/^(?:sqlx|diesel|dbmate)$/, /^(?:database |db )?(?:drop|reset)\b/],
];

export interface DatabaseLoss {
  /** The database, or `undefined` when the command does not say which. */
  readonly name: string | undefined;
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
    /** Where a file of this name lies, when that is one of the chat's own folders. */
    readonly isOwnFile: (file: string) => boolean;
    /** `PGDATABASE=x`, `DB_DATABASE=x` on the line or before it. */
    readonly named: string | undefined;
  },
): DatabaseLoss | undefined {
  const { where, inputs, reads, isOwnFile, named } = input;
  const judge = (names: ReadonlyArray<string | undefined>) => {
    const left = names.find((name) => name === undefined || !isTest(name, where));
    return names.some((name) => name === undefined || name === left) ? { name: left } : undefined;
  };
  const from = args.findIndex((arg) => /(?:^|\/)(?:artisan|console|manage\.py)$/.test(arg));
  const ended = args.indexOf("--");
  const told = args.slice(Math.max(from, 0), ended > from ? ended : undefined);
  // the command is the first word that is no option, wherever the options stand
  const words = told.filter((arg) => !arg.startsWith("-")).map(inFull);
  const does = [told.join(" "), words.join(" ")];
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
    if (places.length > 0 && places.every((place) => place === "testing")) return undefined;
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
    const at = given.indexOf("drop");
    return at < 0 ? undefined : judge([given[at + 1]]);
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
      : /^[^?]*\/([^/?]+)(?:\?|$)/.exec(url.replace("://", ""))?.[1]) ?? named;
  const isSqlite = tool === "sqlite3";
  const one = (name: string | undefined) =>
    isSqlite && name !== undefined && (name === ":memory:" || isOwnFile(name)) ? "test" : name;
  if (tool === "pg_restore")
    return args.some((arg) => /^-\w*c\w*$/.test(arg) || isCut(arg, "--clean"))
      ? judge([one(database)])
      : undefined;
  if (/^(?:mysqlimport|mariadb-import)$/.test(tool))
    return args.some((arg) => /^-[a-zA-Z]*d/.test(arg) || isCut(arg, "--delete"))
      ? judge([one(database)])
      : undefined;
  if (!CLIENTS.test(tool)) return undefined;
  const texts = [...args, ...inputs].map(plain);
  if (/^mongo(?:sh)?$/.test(tool))
    return texts.some((text) => MONGO.test(text)) ? judge([one(database)]) : undefined;
  const lost = texts.flatMap((text) => deletedBy(text, tool === "psql"));
  // SQL that only the run knows: `-e "$(cat a.sql)"`
  const isHidden = args.some(
    (arg, at) =>
      /^\$\{?\w*\}?$/.test(arg) && /^(?:-\w*[ec]|--(?:execute|command))$/.test(args[at - 1] ?? ""),
  );
  // `use x;` and `\c x` lead it to another one
  const led = texts.flatMap((text) =>
    [...text.matchAll(/(?:^|[;\n"'])\s*(?:use|\\c(?:onnect)?)\s+["'`]?([\w$-]+)/gi)].map(
      ([, name]) => name!,
    ),
  );
  const here = led.length > 0 ? led : [one(database)];
  const file =
    args.some((arg) => /^(?:-\w*f|--file(?:=.*)?)$/.test(arg)) ||
    /(?:^|\s)(?:source|\\i|\\\.|\.read|\.restore)\s/.test(texts.join("\n"));
  return judge([
    ...lost.flatMap((name) =>
      // in PostgreSQL a schema is a part of the database
      name === null || (tool === "psql" && !/\bdrop\s+database\b/i.test(texts.join("\n")))
        ? here
        : [name],
    ),
    // a file of SQL mostly drops what it brings again
    ...(reads || file || isHidden ? here : []),
  ]);
}

/** A call that runs the SQL it is given, in Python, Node and PHP. */
const RUNS_SQL =
  /\b(?:execute\w*|query\w*|exec|statement|unprepared|raw|\$executeRaw\w*)\s*\(\s*[rbfu]{0,2}(['"`]{1,3})((?:\\[\s\S]|(?!\1)[\s\S])*)\1/g;
const PHP_DELETES =
  /(?:::|->)(?:truncate|forceDelete)\(|\bDB::table\([^)]*\)->delete\(|::query\(\)->(?:forceD|d)elete\(|\bSchema::(?:drop|dropIfExists|dropAllTables)\(|\bArtisan::call\(\s*['"](?:migrate:(?:fresh|refresh|reset|rollback)|db:wipe)/i;
const CODE_DELETES = /\b(?:dropDatabase|flushall|flushdb)\s*\(|\.deleteMany\(\s*(?:\{\s*\})?\s*\)/i;
/** A call that connects somewhere, or says to what: its arguments name the database. */
const CONNECTS =
  /\b(?:new\s+\\?(?:PDO|Client|Pool|Database\w*|SQLite3|mysqli|MongoClient|Redis)|connect|createConnection|createPool|create_engine|mysqli_connect|MongoClient|putenv|config)\s*\(((?:[^()]|\([^()]*\))*)\)/g;
const NAMES_DATABASE =
  /(?:\bdbname=|DB_DATABASE=|\b(?:database|dbname|db)['"]?\s*(?:=>|=|:)\s*['"]|\w:\/\/[^\s'"/]+\/)([\w.-]+)|['"](?:sqlite:\/*)?([\w./~-]*\.(?:sqlite3?|db)|:memory:)['"]/g;
const COMMENTS = /\/\*[\s\S]*?\*\/|(?<![:\w'"])(?:\/\/|#)[^\n]*/g;

/** A framework deletes where its settings say, wherever else the code connects. */
const SETS = /^(?:config|putenv)\b/;
/** Whether every connection the code makes names a test database. A name that stands elsewhere says nothing. */
function connectsToTest(code: string, where: WorkRoots, isFramework: boolean): boolean {
  const calls = [...code.replace(COMMENTS, " ").matchAll(CONNECTS)];
  return (
    calls.some(([call]) => !isFramework || SETS.test(call)) &&
    calls.every(([, args]) => {
      const names = [...args!.matchAll(NAMES_DATABASE)].map(([, name, file]) => name ?? file!);
      return names.length > 0 && names.every((name) => name === ":memory:" || isTest(name, where));
    })
  );
}

/** Inline code that visibly deletes data, for a database it does not show to be a test. */
export const codeDeletesData = (code: string, isPhp: boolean, where: WorkRoots): boolean =>
  ([...code.matchAll(RUNS_SQL)]
    // `->` is PHP: in another language that is the text of a file it writes
    .filter(({ index }) => isPhp || code.slice(index - 2, index) !== "->")
    // the text can go on behind it: `'DELETE FROM ' . $table . ' WHERE …'`
    .flatMap((call) =>
      deletedBy(`${call[2]}${/^[^;]*/.exec(code.slice(call.index + call[0].length))![0]}`),
    )
    .some((name) => name === null || !isTest(name, where)) ||
    CODE_DELETES.test(code) ||
    (isPhp && PHP_DELETES.test(code))) &&
  !connectsToTest(code, where, isPhp && PHP_DELETES.test(code));
