// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a command's text; no IO.
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

import type { GateHit } from "./matcher.ts";

// Whether a shell command's effects stay inside the session's folder, its project's worktrees and
// temp folders (the owner's "Allow project + temp work"). It only reads the text and answers true
// only for shapes it knows: any other program, path or construct is false, and the gate asks.
// What a script file inside those folders does is not read.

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
const SYSTEM_BIN = ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const DEVICES = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty"];
export const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"];
const PYTHON = /^python[0-9.]*$/;
const DELETERS = ["rm", "rmdir"];
const CHANGERS = [
  ...DELETERS,
  "mv",
  "cp",
  "ln",
  "chmod",
  "touch",
  "mkdir",
  "tee",
  "truncate",
  "tar",
  "sed",
];
const PRINTERS = ["echo", "printf"];
const READERS =
  "cat ls head tail wc sort uniq cut tr grep egrep fgrep diff cmp comm basename dirname realpath readlink stat file du date sleep true false : test [ [[ pwd set shift exit return break continue wait mktemp".split(
    " ",
  );
/** Readers that can print their arguments, which may be written to a script and run. */
const PRINTING_READERS = "od hexdump tac nl rev fold column paste seq md5 sha256sum jq which".split(
  " ",
);
/** One file or program name: nothing in it could be shell text of its own. */
const NAME = /^[\w.+@%~${}/\u0000\u0003-]+$/;
/** `jq` and `hexdump` options that load a program from a file. */
const LOADS_PROGRAM = /^-(\w*[fL]|-from-file|-library-path)/;
const GIT_READS =
  "status diff log show rev-parse ls-files ls-tree cat-file branch archive blame grep merge-base".split(
    " ",
  );
const GIT_CHANGES = "add commit init mv rm restore checkout switch".split(" ");
const OPENS = ["{", "if", "do"];
const CLOSES = ["}", "fi", "done"];
export const KEYWORDS = [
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
];
const NETWORK =
  /:\/\/|\b(ssh|scp|sftp|rsync|curl|wget|ncat|netcat|telnet|lftp|socat|mosh|autossh|sudo)\b|\bgh\s/;
const CODE_CALLS =
  /\b(subprocess|popen|pty|os\.(system|exec\w*|spawn\w*|posix_spawn\w*|chdir)|chdir|exec\w*\s*\(|spawn\w*\s*\(|system\s*\(|eval\s*\(|compile\s*\(|__import__|importlib|urllib|requests\.|socket|smtplib|ftplib|httpx?\.|aiohttp|fetch\s*\(|XMLHttpRequest|WebSocket|ctypes|environ|process\.env|expanduser|homedir|Path\.home|getenv|dirname\(|\.parents?\b)|['"](node:)?(https?|http2|net|tls|dgram|child_process|cluster)['"]/i;
const DELETES = /\b(rm\s+-\w*[rR]|rmdir|unlink|rmtree|removedirs|os\.remove|rmSync|unlinkSync)/;
/** What a shell reads as a space without there being one. */
const HIDDEN_SPACE = /\$(IFS\b|\{IFS\b[^}]*\})/g;
const HOME_TEXT = /\$\{?HOME\b|(^|[\s'"`=(:,])~(\/|$|[\s'"])/m;
const PARENT_TEXT = /(^|[^.\w])\.\.\/|['"]\.\.['"]/;
const ABSOLUTE = /(^|[\s'"=(:,[{<>|;`])(\/[^\s'"`;|&()<>,\]}]*)/g;
// Private marks in a word: a substitution's number between NULs, a `$` that is plain text, and a
// `$` outside quotes, whose value the shell splits at spaces.
export const MARK = /\u0000(\d+)\u0000/;
const LITERAL_DOLLAR = "\u0002";
export const SPLIT_DOLLAR = "\u0003";
export const MAX_DEPTH = 8;

/** Hits the confined check may clear: a program the matcher could not read, never a named server. */
export const confinable = (hits: ReadonlyArray<GateHit>) =>
  hits.every(
    (hit) => hit.host === null && (hit.tool === "unread command" || SHELLS.includes(hit.tool)),
  );

export function confined(command: string, where: WorkRoots): boolean {
  // the private marks may not come from the command itself
  if (/[\u0000-\u0003]/.test(command)) return false;
  const state = startState(where, true);
  state.left = !inside(where, where.cwd);
  if (state.left) state.cwd = undefined;
  try {
    return script(command, state, 0) && !(state.left && state.relativeInBody);
  } catch {
    // whatever this check cannot read, the owner is asked about
    return false;
  }
}

export const startState = (where: WorkRoots, strict: boolean): State => ({
  where,
  strict,
  cwd: where.cwd,
  left: false,
  relativeInBody: false,
  vars: new Map(),
  functions: new Set(),
});

/** The command uses a construct this check does not follow. */
class Unreadable extends Schema.TaggedError<Unreadable>()("Unreadable", {}) {}

export interface State {
  readonly where: WorkRoots;
  /** Proving that work stays inside refuses what it cannot follow; finding what leaves reads on. */
  readonly strict: boolean;
  cwd: string | undefined;
  /** Whether a `cd` left the roots. It never clears: a later `cd` back may fail or sit in a subshell. */
  left: boolean;
  /** A function or loop used a relative path, so it may run after a later `cd`. */
  relativeInBody: boolean;
  /** Absolute paths inside the roots; `undefined` for a variable set to anything else. */
  readonly vars: Map<string, string | undefined>;
  readonly functions: Set<string>;
}

export interface Simple {
  readonly words: Array<string>;
  readonly redirects: Array<{ readonly op: string; readonly target: string }>;
  readonly bodies: Array<string>;
  /** Runs for certain and in this shell, so what it assigns is really set afterwards. */
  sure: boolean;
  inBody: boolean;
  /** Written in a function's body, which runs after what follows it. */
  later: boolean;
  /** The subshells it runs in, outermost first; each has a working folder of its own. */
  subshells: ReadonlyArray<number>;
}

type Token =
  | { readonly kind: "word"; readonly text: string }
  | { readonly kind: "op"; readonly text: string }
  | { readonly kind: "body"; readonly text: string };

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
export const isDevice = (target: string) =>
  DEVICES.includes(target) || target.startsWith("/dev/fd/");
const isSystemProgram = (target: string) => SYSTEM_BIN.includes(NodePath.dirname(target));
export const plain = (text: string) =>
  text.replaceAll(LITERAL_DOLLAR, "$").replaceAll(SPLIT_DOLLAR, "$");
const quotedChar = (c: string) => (c === "$" ? LITERAL_DOLLAR : c);

function script(text: string, state: State, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  const subs: Array<string> = [];
  return assemble(tokenize(text, subs, true), state).every((simple) =>
    check(simple, subs, state, depth),
  );
}

export function tokenize(text: string, subs: Array<string>, strict: boolean): Array<Token> {
  const chars = Array.from(text);
  const tokens: Array<Token> = [];
  const heredocs: Array<{ delimiter: string; quoted: boolean; strip: boolean }> = [];
  let word: string | undefined;
  let i = 0;
  const add = (part: string) => {
    word = (word ?? "") + part;
  };
  const flush = () => {
    if (word !== undefined) tokens.push({ kind: "word", text: word });
    word = undefined;
  };
  const substitution = (): boolean => {
    const backtick = chars[i] === "`";
    if (!backtick && !(chars[i] === "$" && chars[i + 1] === "(")) return false;
    i += backtick ? 1 : 2;
    const start = i;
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
    }
    if (i >= chars.length) throw new Unreadable();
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
      if (next !== undefined && next !== "\n") add(quotedChar(next));
      i += 2;
    } else if (c === "'") {
      const end = chars.indexOf("'", i + 1);
      if (end < 0) throw new Unreadable();
      add(
        chars
          .slice(i + 1, end)
          .map(quotedChar)
          .join(""),
      );
      i = end + 1;
    } else if (c === '"') {
      add("");
      i += 1;
      while (i < chars.length && chars[i] !== '"') {
        if (substitution()) continue;
        if (chars[i] === "\\" && i + 1 < chars.length) {
          if (chars[i + 1] !== "\n") add(quotedChar(chars[i + 1]!));
          i += 2;
        } else add(chars[i++]!);
      }
      if (i >= chars.length) throw new Unreadable();
      i += 1;
    } else if (c === "$") {
      // `$'\057etc'` spells a path in escapes
      const quotes = next === "'" || next === '"';
      if (quotes && strict) throw new Unreadable();
      if (!quotes) add(SPLIT_DOLLAR);
      i += 1;
      if (next === "{") {
        const end = chars.indexOf("}", i);
        if (end < 0) throw new Unreadable();
        add(chars.slice(i, end + 1).join(""));
        i = end + 1;
      }
    } else if (strict && c === "{" && next !== undefined && !/\s/.test(next)) {
      // `{a,/etc}` is several words
      throw new Unreadable();
    } else if (c === "#" && word === undefined) {
      while (i < chars.length && chars[i] !== "\n") i += 1;
    } else if (c === "<" || c === ">" || (c === "&" && next === ">")) {
      if (word !== undefined && /^[0-9]+$/.test(word)) word = undefined;
      flush();
      const operator = /^(<<<|<<-|<<|<>|<&|<|&>>|&>|>>|>&|>\||>)/.exec(
        chars.slice(i, i + 3).join(""),
      )![0];
      i += operator.length;
      const descriptor = /^(\d+|-)(?![\w./$-])/.exec(chars.slice(i, i + 8).join(""));
      if (/^[<>]&$/.test(operator) && descriptor !== null) {
        i += descriptor[0].length;
        continue;
      }
      tokens.push({ kind: "op", text: operator });
      if (operator === "<<" || operator === "<<-") {
        while (chars[i] === " " || chars[i] === "\t") i += 1;
        const start = i;
        while (i < chars.length && !/[\s;|&()<>]/.test(chars[i]!)) i += 1;
        const raw = chars.slice(start, i).join("");
        const delimiter = raw.replace(/['"\\]/g, "");
        if (delimiter === "") throw new Unreadable();
        heredocs.push({ delimiter, quoted: raw !== delimiter, strip: operator === "<<-" });
        tokens.push({ kind: "word", text: delimiter });
      }
    } else if (/[\n;|&()]/.test(c)) {
      flush();
      i += 1;
      let operator = c;
      if (/[;|&]/.test(c) && chars[i] === c) operator += chars[i++];
      for (const doc of c === "\n" ? heredocs.splice(0) : []) {
        const lines = chars.slice(i).join("").split("\n");
        const end = lines.findIndex(
          (line) => (doc.strip ? line.replace(/^\t+/, "") : line) === doc.delimiter,
        );
        if (end < 0) throw new Unreadable();
        const body = lines.slice(0, end).join("\n");
        // the shell runs what an unquoted body substitutes
        if (strict && !doc.quoted && /\$\(|`/.test(body)) throw new Unreadable();
        tokens.push({ kind: "body", text: body });
        i += Array.from(lines.slice(0, end + 1).join("\n")).length + 1;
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
  if (heredocs.length > 0) throw new Unreadable();
  return tokens;
}

export function assemble(tokens: ReadonlyArray<Token>, state: State): Array<Simple> {
  const commands: Array<Simple> = [];
  let opened = 0;
  let subshells: ReadonlyArray<number> = [];
  let blocks = 0;
  let conditional = false;
  /** How deep the function being read sits. */
  let functionAt: number | undefined;
  const fresh = (): Simple => ({
    words: [],
    redirects: [],
    bodies: [],
    sure: true,
    inBody: false,
    later: false,
    subshells: [],
  });
  let current = fresh();
  const finish = (operator: string) => {
    for (const word of current.words) {
      if (OPENS.includes(word)) blocks += 1;
      else if (!KEYWORDS.includes(word)) break;
    }
    current.sure =
      subshells.length === 0 && blocks === 0 && !conditional && !["|", "&"].includes(operator);
    current.inBody = blocks > 0;
    current.later = functionAt !== undefined;
    current.subshells = subshells;
    if (CLOSES.includes(current.words[0] ?? "")) {
      blocks -= 1;
      if (functionAt !== undefined && blocks <= functionAt) functionAt = undefined;
    }
    if (current.words.length + current.redirects.length > 0) {
      commands.push(current);
      conditional = ["&&", "||", "|"].includes(operator);
    }
    current = fresh();
  };
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]!;
    if (token.kind === "body") current.bodies.push(token.text);
    else if (token.kind === "word") current.words.push(token.text);
    else if (/[<>]/.test(token.text)) {
      const target = tokens[at + 1];
      if (target?.kind !== "word") {
        if (state.strict) throw new Unreadable();
        continue;
      }
      at += 1;
      current.redirects.push({ op: token.text, target: target.text });
    } else if (token.text === "(" && tokens[at + 1]?.text === ")" && current.words.length > 0) {
      // `name() {`: the body's commands are read where they are written
      const body = tokens.slice(at + 2).find((after) => after.text !== "\n");
      if (state.strict && (current.words.length !== 1 || body?.text !== "{"))
        throw new Unreadable();
      state.functions.add(current.words[0]!);
      functionAt ??= blocks;
      current = fresh();
      at += 1;
    } else {
      finish(token.text);
      if (token.text === "(") subshells = subshells.concat(++opened);
      if (token.text === ")") subshells = subshells.slice(0, -1);
    }
  }
  finish("");
  return commands;
}

/** The absolute path a word names, or `undefined` when this check cannot tell. */
export function place(
  raw: string,
  subs: ReadonlyArray<string>,
  simple: Simple,
  state: State,
): string | undefined {
  if (!state.strict) return locate(raw, subs, simple, state);
  const word = raw.replaceAll(SPLIT_DOLLAR, "$");
  const mark = MARK.exec(word);
  const variable = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?[-=][^}]*)?\})/.exec(word);
  let head: string | undefined;
  let rest = word;
  if (mark?.index === 0) {
    head = substituted(subs[Number(mark[1])]!, simple, state);
    rest = word.slice(mark[0].length);
  } else if (variable !== null) {
    head = lookup(variable[1] ?? variable[2]!, state);
    rest = word.slice(variable[0].length);
  } else if (word === "~" || word.startsWith("~/")) {
    head = lookup("HOME", state);
    rest = word.slice(1);
  } else if (word.startsWith("/")) head = "/";
  else if (!word.startsWith("~")) {
    head = state.cwd;
    if (simple.inBody) state.relativeInBody = true;
    // a `cd` before this may have failed, so `..` is counted from where the shell started
    if (rest.split("/").includes("..") && state.cwd !== state.where.cwd) return undefined;
  }
  if (head === undefined || rest.includes("$") || MARK.test(rest)) return undefined;
  if (mark !== null || variable !== null) {
    // the shell splits an unquoted value at its spaces
    if (/\s/.test(head) && raw.startsWith(SPLIT_DOLLAR)) return undefined;
    if (rest !== "" && !rest.startsWith("/")) return undefined;
    if (rest.split("/").includes("..")) return undefined;
  }
  return NodePath.resolve(head, `./${plain(rest)}`);
}

/** `place` for finding what leaves: a known value is filled in wherever it stands in the word. */
function locate(
  raw: string,
  subs: ReadonlyArray<string>,
  simple: Simple,
  state: State,
): string | undefined {
  let word = raw
    .replaceAll(SPLIT_DOLLAR, "$")
    .replace(
      /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?[-=?][^}]*)?\})/g,
      (text, bare, braced) => lookup(bare ?? braced, state) ?? text,
    )
    .replace(
      new RegExp(MARK, "g"),
      (text, index) => substituted(subs[Number(index)]!, simple, state) ?? text,
    );
  if (word === "~" || word.startsWith("~/")) word = `${state.where.home}${word.slice(1)}`;
  if (word.startsWith("~") || (state.cwd === undefined && !word.startsWith("/"))) return undefined;
  const resolve = (known: string) => NodePath.resolve(state.cwd ?? "/", plain(known));
  const unknown = word.search(/[$\u0000]/);
  if (unknown < 0) return resolve(word);
  if (unknown === 0) return undefined;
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
function substituted(sub: string, simple: Simple, state: State): string | undefined {
  if (sub.trim() === "pwd") return state.cwd;
  const subs: Array<string> = [];
  const [command, ...more] = assemble(tokenize(sub, subs, state.strict), state);
  if (!state.strict) {
    if ([command, ...more].some((each) => each?.words[0] !== "mktemp")) return undefined;
    const template = command!.words.slice(1).find((word) => !word.startsWith("-"));
    const made = NodePath.resolve(state.where.tempDir, "mktemp");
    // whatever it is named after, what `mktemp` makes is new
    return template === undefined ? made : (locate(template, subs, simple, state) ?? made);
  }
  if (command?.words[0] !== "mktemp" || more.length > 0) return undefined;
  const [template, ...others] = command.words.slice(1).filter((word) => !/^-[dqu]+$/.test(word));
  if (template === undefined) return NodePath.resolve(state.where.tempDir, "mktemp");
  if (template.startsWith("-") || others.length > 0) return undefined;
  return place(template, subs, simple, state);
}

function assign(
  name: string,
  value: string,
  subs: ReadonlyArray<string>,
  simple: Simple,
  state: State,
): boolean {
  // a bare word (`x=ssh`) is found on PATH when it runs, not in this folder
  const known =
    simple.sure && namesFile(value)
      ? place(value.replaceAll(SPLIT_DOLLAR, "$"), subs, simple, state)
      : undefined;
  const target = known !== undefined && inside(state.where, known) ? known : undefined;
  // code already read with the old value may run again with this one
  if (target === undefined && state.vars.get(name) !== undefined) return false;
  // once unknown, always unknown: which assignment ran last is not known
  if (!state.vars.has(name)) state.vars.set(name, target);
  else if (state.vars.get(name) !== target) state.vars.set(name, undefined);
  return ![...(state.vars.get(name) ?? "")].some((c) => "*?[".includes(c));
}

const pathish = (word: string) => word.includes("/") || word.startsWith("~");
/** A word that names a file where one is expected, an expansion included. */
const namesFile = (word: string) => pathish(word) || /^[$\u0000\u0003]/.test(word);

/** Text another program reads or runs: no network, no home, every absolute path in a root. */
function textStays(raw: string, state: State, code: boolean): boolean {
  const body = plain(raw).replace(HIDDEN_SPACE, " ");
  if (NETWORK.test(body) || HOME_TEXT.test(body) || PARENT_TEXT.test(body)) return false;
  if (code && CODE_CALLS.test(body)) return false;
  for (const match of body.matchAll(ABSOLUTE)) {
    const target = match[2]!;
    const before = body.slice(0, match.index + match[1]!.length);
    // `"$out"/x` goes on from the variable
    if (/\$\{?\w+\}?['"]$/.test(before)) continue;
    if (target === "/" && /\bcd $/.test(before)) continue;
    // a `/` quoted in Markdown prose
    if (target === "/" && before.endsWith("`") && !DELETES.test(body)) continue;
    const found = NodePath.resolve(target);
    if (!inside(state.where, found) && !isDevice(found) && !isSystemProgram(found)) return false;
  }
  return true;
}

/** Whether a program only reads and prints; one that is not known, or loads its own program, is false. */
function onlyReads(tool: string, args: ReadonlyArray<string>, state: State): boolean {
  // without `-v` it runs its argument
  if (tool === "command") return args[0] === "-v";
  if (!PRINTING_READERS.includes(tool)) return READERS.includes(tool);
  if (/^(jq|hexdump)$/.test(tool) && args.some((arg) => LOADS_PROGRAM.test(arg))) return false;
  return args.every((arg) => {
    // `check` looks at a path itself; only jq and seq can join bare names into a command
    if (NAME.test(arg) && (pathish(arg) || !/^(jq|seq)$/.test(tool))) return true;
    // jq's `//` is an operator, not the root folder
    const text = tool === "jq" && !DELETES.test(arg) ? arg.replaceAll(" // ", " ") : arg;
    return textStays(text, state, false);
  });
}

function check(simple: Simple, subs: ReadonlyArray<string>, state: State, depth: number): boolean {
  const at = (word: string) => place(word, subs, simple, state);
  const fileStays = (word: string) => {
    const target = at(word);
    return target !== undefined && (inside(state.where, target) || isDevice(target));
  };
  // a substitution runs with its command, after the commands before it set their variables
  for (const word of [...simple.words, ...simple.redirects.map(({ target }) => target)]) {
    for (const mark of word.split("\u0000").filter((_, index) => index % 2 === 1)) {
      const sub = subs[Number(mark)]!;
      const arithmetic = /^\([\w\s+*/%<>=!&|()$-]*\)$/.test(sub);
      if (!arithmetic && !script(sub, state, depth + 1)) return false;
    }
  }
  let words = simple.words;
  const assigned: Array<readonly [string, string]> = [];
  while (words.length > 0) {
    const set = /^([A-Za-z_]\w*)=(.*)$/s.exec(words[0]!);
    if (set !== null) assigned.push([set[1]!, set[2]!]);
    else if (!KEYWORDS.includes(words[0]!)) break;
    words = words.slice(1);
  }
  const [program, ...args] = words;
  // `d=… command` sets it for that command only
  if (program !== undefined && assigned.length > 0) simple.sure = false;
  if (!assigned.every(([name, value]) => assign(name, value, subs, simple, state))) return false;
  if (!simple.redirects.every(({ op, target }) => op.startsWith("<<") || fileStays(target)))
    return false;
  const inputs = [
    ...simple.bodies,
    ...simple.redirects.filter(({ op }) => op === "<<<").map(({ target }) => target),
  ];
  if (program === undefined) return true;

  let own = state.functions.has(program);
  if (namesFile(program)) {
    const target = at(program);
    if (target === undefined || /[*?[]/.test(program)) return false;
    own = inside(state.where, target);
    if (!own && !isSystemProgram(target)) return false;
  }
  const tool = NodePath.basename(program);

  if (tool === "cd") {
    const target = args.length === 1 && args[0] !== "-" ? at(args[0]!) : undefined;
    if (target === undefined || !inside(state.where, target)) state.left = true;
    state.cwd = state.left ? undefined : target;
    return true;
  }
  if (tool === "for") {
    const [name, keyword, ...list] = args;
    if (name === undefined || keyword !== "in") return false;
    const places = list.map((word) => (namesFile(word) ? at(word) : undefined));
    const known = places.every((target) => target !== undefined && inside(state.where, target));
    if (state.vars.has(name)) return false;
    state.vars.set(name, known && simple.sure ? places[0] : undefined);
    return true;
  }
  if (SHELLS.includes(tool)) {
    // the child does not see this shell's variables or functions
    const child: State = { ...state, vars: new Map(), functions: new Set() };
    const run = (body: string) => {
      const stays = !MARK.test(body) && script(plain(body), child, depth + 1);
      state.relativeInBody ||= child.relativeInBody;
      return stays && !(child.left && child.relativeInBody);
    };
    const [first, ...rest] = args.filter((arg) => !/^-[eux]+$/.test(arg));
    if (first === "-c") return rest[0] !== undefined && run(rest[0]);
    if (first === undefined || first === "-s" || first === "-")
      return inputs.length > 0 && inputs.every(run);
    return (
      !first.startsWith("-") &&
      fileStays(first) &&
      rest.every((arg) => !namesFile(arg) || fileStays(arg))
    );
  }
  if (PYTHON.test(tool) || tool === "node") {
    // its own relative paths start where the shell stands
    if (state.left) return false;
    const [first, ...rest] = args.filter(
      (arg) => !(tool === "node" ? /^--input-type=module$/ : /^-[IEsSuB]+$/).test(arg),
    );
    const inline = tool === "node" ? ["-e", "-p", "--eval", "--print"] : ["-c"];
    const others = first !== undefined && inline.includes(first) ? rest.slice(1) : rest;
    if (!others.every((arg) => !namesFile(arg) || fileStays(arg))) return false;
    if (!inputs.every((body) => textStays(body, state, true))) return false;
    if (first === undefined || first === "-") return inputs.length > 0;
    if (inline.includes(first)) return rest[0] !== undefined && textStays(rest[0], state, true);
    return !first.startsWith("-") && fileStays(first);
  }

  // what it is given may be written to a script and run
  if (!inputs.every((body) => textStays(body, state, false))) return false;
  if (PRINTERS.includes(tool)) return args.every((arg) => textStays(arg, state, false));
  const changes = CHANGERS.includes(tool);
  if (tool === "git") {
    if (!GIT_READS.includes(args[0]!) && (state.left || !GIT_CHANGES.includes(args[0]!)))
      return false;
  } else if (tool === "find") {
    if (args.some((arg) => /^-(delete|exec|ok|f(print|ls))/.test(arg))) return false;
  } else if (tool === "tar") {
    if (
      state.left ||
      args.some((arg) => /^-?[a-zA-Z]*[PI]|^--(?!exclude|directory=|file=|strip)/.test(arg))
    )
      return false;
  } else if (tool === "sed") {
    // its script can write files
    if (!args.every((arg) => textStays(arg, state, false))) return false;
  } else if (!own && !changes && !onlyReads(tool, args, state)) return false;

  return args.every((arg) => {
    if (arg.startsWith("-")) {
      // `-C/etc`, `--output=/etc/x`
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : undefined;
      return value === undefined
        ? !/[/~$\u0000\u0003]/.test(arg)
        : !namesFile(value) || fileStays(value);
    }
    if (DELETERS.includes(tool)) {
      const target = at(arg);
      return target !== undefined && deletable(state.where, target);
    }
    return !(changes || pathish(arg)) || fileStays(arg);
  });
}
