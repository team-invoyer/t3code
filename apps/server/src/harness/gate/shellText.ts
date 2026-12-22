// Reads a shell command's text into the simple commands it runs, and works out which paths they
// name. It only reads the text: nothing is run, and what the text does not show stays unknown.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a command's text; no IO.
import * as NodePath from "node:path";

export interface WorkRoots {
  /** Where the shell stands. */
  readonly cwd: string;
  /** The session's folder and its project's worktrees folder. */
  readonly roots: ReadonlyArray<string>;
  /** `$TMPDIR` as the session sees it. */
  readonly tempDir: string;
  readonly home: string;
}

const TEMP_ROOTS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];
const DEVICES = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty"];
export const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"];
const OPENS = ["{", "if", "do"];
const CLOSES = ["}", "fi", "done"];
const KEYWORDS = [
  ...OPENS,
  ...CLOSES,
  "then",
  "else",
  "elif",
  "while",
  "until",
  "!",
  "time",
  "export",
  "local",
  "readonly",
  "declare",
  "typeset",
];
// Private marks in a word: a substitution's number between NULs, a `$` that is plain text, and a
// `$` outside quotes, whose value the shell splits at spaces.
export const MARK = /\u0000(\d+)\u0000/g;
const LITERAL_DOLLAR = "\u0002";
export const SPLIT_DOLLAR = "\u0003";
export const MAX_DEPTH = 32;
/** How many texts of one command are read: `x='eval "$x"; eval "$x"'` doubles at every level. */
export const MAX_READS = 10_000;
/** A longer value is not followed: `A="$A$A"` doubles each time. */
export const MAX_VALUE = 4096;

export interface State {
  readonly where: WorkRoots;
  cwd: string | undefined;
  /** What each variable holds; `undefined` when that cannot be told. */
  readonly vars: Map<string, string | undefined>;
}

export interface Simple {
  words: Array<string>;
  readonly redirects: Array<{ readonly op: string; readonly target: string }>;
  /** Its here-documents, and what the shell runs inside them. */
  readonly bodies: Array<string>;
  /** The command whose output it reads. */
  readonly from: Simple | undefined;
  /** Runs for certain and in this shell, so what it assigns is really set afterwards. */
  sure: boolean;
  /** Written in a function's body, which runs after what follows it. */
  later: boolean;
  /** The subshells it runs in, outermost first; each has a working folder of its own. */
  subshells: ReadonlyArray<number>;
  /** The subshell in its arguments: `bash <(…)`. */
  opens?: number;
}

export interface Script {
  readonly commands: ReadonlyArray<Simple>;
  /** The text of each substitution, by the number in its mark. */
  readonly subs: ReadonlyArray<string>;
}

interface Token {
  readonly kind: "word" | "op" | "body" | "runs";
  readonly text: string;
}

const within = (target: string, root: string) =>
  target === root || target.startsWith(root === "/" ? root : `${root}/`);
const allRoots = (where: WorkRoots) => [
  ...where.roots,
  NodePath.resolve(where.tempDir),
  ...TEMP_ROOTS,
];
export const inside = (where: WorkRoots, target: string) =>
  allRoots(where).some((root) => within(target, root));
/** What is deleted sits in a root and is neither a root nor a folder that holds one. */
export const deletable = (where: WorkRoots, target: string) =>
  inside(where, target) && !allRoots(where).some((root) => within(root, target));
/** `/dev/tcp/host/port` is a connection, which the server half of the gate judges. */
export const isDevice = (target: string) =>
  DEVICES.includes(target) || /^\/dev\/(fd|tcp|udp)\//.test(target);
/** A word as text; a substitution in it is a `$`, which names nothing. */
export const plain = (text: string) => text.replace(MARK, "$").replace(/[\u0002\u0003]/g, "$");
/** The numbers of the substitutions a text holds. */
export const marks = (text: string) => [...text.matchAll(MARK)].map((match) => Number(match[1]));
const quoted = (text: string) => text.replaceAll("$", LITERAL_DOLLAR);
const unescaped = (text: string) =>
  text
    .replace(/\\(?:x([0-9a-fA-F]{1,2})|([0-7]{1,3})|(.))/gs, (_, hex, octal, char) =>
      hex !== undefined
        ? String.fromCharCode(parseInt(hex, 16))
        : octal !== undefined
          ? String.fromCharCode(parseInt(octal, 8))
          : char === "n"
            ? "\n"
            : char,
    )
    .replace(/[\u0000-\u0003]/g, "");

/** The scripts in a text: one, and each line alone too when a quote or a here-document stays open. */
export function read(text: string): ReadonlyArray<Script> {
  const subs: Array<string> = [];
  const { tokens, open } = tokenize(text.replace(/[\u0000-\u0003]/g, ""), subs);
  const script = { commands: assemble(tokens), subs };
  const lines = open ? text.split("\n") : [];
  return lines.length > 1 ? [script, ...lines.flatMap((line) => read(line))] : [script];
}

function tokenize(text: string, subs: Array<string>) {
  const chars = Array.from(text);
  const tokens: Array<Token> = [];
  const heredocs: Array<{ delimiter: string; quoted: boolean; strip: boolean }> = [];
  let open = false;
  let word: string | undefined;
  let i = 0;
  const add = (part: string) => {
    word = (word ?? "") + part;
  };
  const flush = () => {
    if (word !== undefined) tokens.push({ kind: "word", text: word });
    word = undefined;
  };
  /** Reads what follows `<<`. */
  const heredoc = () => {
    const strip = chars[i] === "-";
    if (strip) i += 1;
    while (chars[i] === " " || chars[i] === "\t") i += 1;
    const raw = /^(?:'[^']*'|"[^"]*"|\\.|[^\s;|&()<>'"\\])*/.exec(
      chars.slice(i, i + 200).join(""),
    )![0];
    i += Array.from(raw).length;
    const delimiter = raw.replace(/['"\\]/g, "");
    return { delimiter, quoted: raw !== delimiter, strip };
  };
  /** Reads a here-document's lines up to its delimiter. */
  const body = (doc: (typeof heredocs)[number]) => {
    const start = i;
    while (i < chars.length) {
      const from = i;
      const end = chars.indexOf("\n", i);
      i = end < 0 ? chars.length : end + 1;
      const line = chars.slice(from, end < 0 ? undefined : end).join("");
      if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delimiter)
        return chars.slice(start, from).join("");
    }
    open = true;
    return chars.slice(start).join("");
  };
  const substitution = (): boolean => {
    const backtick = chars[i] === "`";
    if (!backtick && !(chars[i] === "$" && chars[i + 1] === "(")) return false;
    i += backtick ? 1 : 2;
    const start = i;
    const waiting: typeof heredocs = [];
    let depth = 1;
    let quote: string | undefined;
    for (; i < chars.length; i++) {
      const c = chars[i]!;
      if (c === "\\" && quote !== "'") i += 1;
      else if (quote !== undefined) {
        if (c === quote) quote = undefined;
      } else if (backtick) {
        if (c === "`") break;
      } else if (c === "'" || c === '"') quote = c;
      else if (c === "(") depth += 1;
      else if (c === ")" && --depth === 0) break;
      else if (c === "#" && /\s/.test(chars[i - 1]!)) {
        while (i + 1 < chars.length && chars[i + 1] !== "\n") i += 1;
      } else if (c === "<" && chars[i + 1] === "<") {
        i += 2;
        if (chars[i] !== "<") {
          waiting.push(heredoc());
          i -= 1;
        }
      } else if (c === "\n" && waiting.length > 0) {
        i += 1;
        for (const doc of waiting.splice(0)) body(doc);
        i -= 1;
      }
    }
    open ||= i >= chars.length;
    subs.push(chars.slice(start, i).join(""));
    i += 1;
    add(`\u0000${subs.length - 1}\u0000`);
    return true;
  };
  while (i < chars.length) {
    if (substitution()) continue;
    const c = chars[i]!;
    const next = chars[i + 1];
    if (c === "\\") {
      if (next !== undefined && next !== "\n") add(quoted(next));
      i += 2;
    } else if (c === "'") {
      const end = chars.indexOf("'", i + 1);
      open ||= end < 0;
      add(quoted(chars.slice(i + 1, end < 0 ? undefined : end).join("")));
      i = end < 0 ? chars.length : end + 1;
    } else if (c === "$" && next === "'") {
      // `$'\057etc'` spells a path in escapes
      const start = (i += 2);
      while (i < chars.length && chars[i] !== "'") i += chars[i] === "\\" ? 2 : 1;
      open ||= i >= chars.length;
      add(quoted(unescaped(chars.slice(start, i).join(""))));
      i += 1;
    } else if (c === '"' || (c === "$" && next === '"')) {
      add("");
      i += c === "$" ? 2 : 1;
      while (i < chars.length && chars[i] !== '"') {
        if (substitution()) continue;
        if (chars[i] === "\\" && i + 1 < chars.length) {
          if (chars[i + 1] !== "\n") add(quoted(chars[i + 1]!));
          i += 2;
        } else add(chars[i++]!);
      }
      open ||= i >= chars.length;
      i += 1;
    } else if (c === "$") {
      add(SPLIT_DOLLAR);
      i += 1;
      if (next === "{") {
        while (i < chars.length && chars[i] !== "}") if (!substitution()) add(chars[i++]!);
        open ||= i >= chars.length;
        add("}");
        i += 1;
      }
    } else if (c === "#" && word === undefined) {
      while (i < chars.length && chars[i] !== "\n") i += 1;
    } else if (c === "<" || c === ">" || (c === "&" && next === ">")) {
      if (word !== undefined && /^[0-9]+$/.test(word)) word = undefined;
      flush();
      const operator = /^(<<<|<<|<>|<&|<|&>>|&>|>>|>&|>\||>)/.exec(
        chars.slice(i, i + 3).join(""),
      )![0];
      i += operator.length;
      const descriptor = /^(\d+|-)(?![\w./$-])/.exec(chars.slice(i, i + 8).join(""));
      if (/^[<>]&$/.test(operator) && descriptor !== null) {
        i += descriptor[0].length;
        continue;
      }
      tokens.push({ kind: "op", text: operator });
      if (operator === "<<") {
        heredocs.push(heredoc());
        tokens.push({ kind: "word", text: heredocs.at(-1)!.delimiter });
      }
    } else if (/[\n;|&()]/.test(c)) {
      flush();
      i += 1;
      let operator = c;
      if (/[;|&]/.test(c) && chars[i] === c) operator += chars[i++];
      for (const doc of c === "\n" ? heredocs.splice(0) : []) {
        const start = i;
        const lines = body(doc);
        tokens.push({ kind: "body", text: doc.quoted ? quoted(lines) : lines });
        if (doc.quoted) continue;
        // the shell runs what an unquoted here-document substitutes
        const end = i;
        for (i = start; i < end;) if (!substitution()) i += chars[i] === "\\" ? 2 : 1;
        i = end;
        if (word !== undefined) tokens.push({ kind: "runs", text: word });
        word = undefined;
      }
      tokens.push({ kind: "op", text: operator });
    } else if (/\s/.test(c)) {
      flush();
      i += 1;
    } else {
      add(c);
      i += 1;
    }
  }
  flush();
  return { tokens, open: open || heredocs.length > 0 };
}

function assemble(tokens: ReadonlyArray<Token>): Array<Simple> {
  const commands: Array<Simple> = [];
  /** The commands whose here-documents come after the line. */
  const waiting: Array<Simple> = [];
  let opened = 0;
  let subshells: ReadonlyArray<number> = [];
  let blocks = 0;
  let conditional = false;
  /** How deep the function being read sits. */
  let functionAt: number | undefined;
  const fresh = (from?: Simple): Simple => ({
    words: [],
    redirects: [],
    bodies: [],
    from,
    sure: true,
    later: false,
    subshells: [],
  });
  let current = fresh();
  let documented: Simple | undefined;
  const finish = (operator: string) => {
    if (current.words[0] === "function") {
      current.words = current.words.slice(2);
      functionAt ??= blocks;
    }
    for (const word of current.words) {
      if (OPENS.includes(word)) blocks += 1;
      else if (!KEYWORDS.includes(word)) break;
    }
    current.sure =
      subshells.length === 0 && blocks === 0 && !conditional && !["|", "&"].includes(operator);
    current.later = functionAt !== undefined;
    current.subshells = subshells;
    if (CLOSES.includes(current.words[0] ?? "")) {
      blocks -= 1;
      if (functionAt !== undefined && blocks <= functionAt) functionAt = undefined;
    }
    const done = current;
    if (done.words.length + done.redirects.length > 0) {
      commands.push(done);
      conditional = ["&&", "||", "|"].includes(operator);
    }
    current = fresh(operator === "|" ? done : undefined);
  };
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]!;
    if (token.kind === "body") (documented = waiting.shift() ?? current).bodies.push(token.text);
    else if (token.kind === "runs") documented?.bodies.push(token.text);
    else if (token.kind === "word") current.words.push(token.text);
    else if (/[<>]/.test(token.text)) {
      const target = tokens[at + 1];
      if (target?.kind !== "word") continue;
      at += 1;
      if (token.text === "<<") waiting.push(current);
      current.redirects.push({ op: token.text, target: target.text });
    } else if (token.text === "(" && tokens[at + 1]?.text === ")" && current.words.length > 0) {
      // `name() {`: the body's commands are read where they are written
      functionAt ??= blocks;
      current = fresh();
      at += 1;
    } else {
      if (token.text === "(") current.opens = opened + 1;
      finish(token.text);
      if (token.text === "(") subshells = subshells.concat(++opened);
      if (token.text === ")") subshells = subshells.slice(0, -1);
    }
  }
  finish("");
  return commands;
}

/** What a simple command sets, and the program it runs with its arguments. */
export function split(words: ReadonlyArray<string>) {
  const assigned: Array<{ readonly name: string; readonly adds: boolean; readonly value: string }> =
    [];
  let keyword = false;
  let at = 0;
  for (; at < words.length; at++) {
    const set = /^([A-Za-z_]\w*)(\+?)=(.*)$/s.exec(words[at]!);
    if (set !== null) assigned.push({ name: set[1]!, adds: set[2] === "+", value: set[3]! });
    else if (KEYWORDS.includes(words[at]!)) keyword = true;
    else if (!(keyword && /^-\w+$/.test(words[at]!))) break;
  }
  return { assigned, command: words.slice(at) };
}

/** The text a command reads on its input, as far as it is written out. */
export function given(simple: Simple): Array<string> {
  const here = simple.redirects.flatMap(({ op, target }) => (op === "<<<" ? [target] : []));
  return [...simple.bodies, ...here, ...(simple.from === undefined ? [] : printed(simple.from))];
}

/** The text `echo`, `printf` or `cat` prints, as far as it is written out. */
export function printed(simple: Simple): Array<string> {
  const [printer = "", ...words] = split(simple.words).command;
  if (printer === "cat") return given(simple);
  if (printer !== "echo" && printer !== "printf") return [];
  const text = words.slice(words.findIndex((word) => !word.startsWith("-"))).join(" ");
  return [text.replaceAll("\\n", "\n")];
}

/** A text with the variables that are known filled in. */
export const filledIn = (raw: string, state: State) =>
  raw
    .replaceAll(SPLIT_DOLLAR, "$")
    .replace(
      /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?[-=?][^}]*)?\})/g,
      (text, bare, braced) => lookup(bare ?? braced, state) ?? text,
    );

/** The absolute path a word names, or `undefined`; a known value is filled in wherever it stands. */
export function place(raw: string, subs: ReadonlyArray<string>, state: State): string | undefined {
  let word = filledIn(raw, state).replace(
    MARK,
    (text, index) => substituted(subs[Number(index)]!, state) ?? text,
  );
  if (word === "~" || word.startsWith("~/")) word = `${state.where.home}${word.slice(1)}`;
  if (word.startsWith("~") || (state.cwd === undefined && !word.startsWith("/"))) return undefined;
  const resolve = (known: string) => NodePath.resolve(state.cwd ?? "/", plain(known));
  const unknown = word.search(/[$\u0000]/);
  if (unknown < 0) return resolve(word);
  if (unknown === 0 || word.slice(unknown).split("/").includes("..")) return undefined;
  const cut = word.lastIndexOf("/", unknown) + 1;
  const target = resolve(word.slice(0, cut));
  // text beside the unknown part (`/tmp/run-$id`) keeps it from being the folder itself
  const named =
    /[\w-]/.test(word.slice(cut, unknown)) ||
    /^(?:\$(?:\w+\b|\{\w+\}|\$)|\u0000\d+\u0000)+[/.-]*\w/.test(word.slice(unknown));
  // the unknown part may still lead into a root, or be empty and leave the root itself
  if (
    allRoots(state.where).some((root) => within(root, target)) &&
    !(named && inside(state.where, target))
  )
    return undefined;
  return NodePath.join(target, "…");
}

export function lookup(name: string, state: State): string | undefined {
  if (state.vars.has(name)) return state.vars.get(name);
  if (name === "TMPDIR") return NodePath.resolve(state.where.tempDir);
  if (name === "PWD") return state.cwd;
  return name === "HOME" ? state.where.home : undefined;
}

/** `$(pwd)`, or the new path `$(mktemp …)` makes; anything else is unknown. */
function substituted(sub: string, state: State): string | undefined {
  if (sub.trim() === "pwd") return state.cwd;
  const { commands, subs } = read(sub)[0]!;
  if (commands.length === 0 || commands.some(({ words }) => words[0] !== "mktemp"))
    return undefined;
  const template = commands[0]!.words.slice(1).find((word) => !word.startsWith("-"));
  const made = NodePath.resolve(state.where.tempDir, "mktemp");
  // whatever it is named after, what `mktemp` makes is new
  return template === undefined ? made : (place(template, subs, state) ?? made);
}
