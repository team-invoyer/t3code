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
  /** A ticket's folder and its project's: the app links the project's plain files and folders into it. */
  readonly linked?: { readonly from: string; readonly to: string } | undefined;
  /** The main folder of the repository the session's folder is a worktree of. */
  readonly main?: string | undefined;
  /** The ticket the server started the chat for, and the branches that were checked out then. */
  readonly own?: { readonly ticket: string | null; readonly branches: ReadonlySet<string> };
  /** When the chat started, in milliseconds: what is older is not its own. */
  readonly since?: number | undefined;
  /** The session works in the owner's own checkout, where files of theirs can lie that git doesn't hold. */
  readonly isOwners?: boolean;
  /** The repositories it works in, as `github.com/team/shop`. */
  readonly repositories?: ReadonlySet<string>;
  /** A live step's chat: nothing outside its folders is let through. */
  readonly isLive?: boolean;
}

const TEMP_ROOTS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];
const DEVICES = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty"];
export const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"];
const OPENS = ["{", "if", "do"];
export const CLOSES = ["}", "fi", "done"];
/** A block that reads its input as a whole. */
const READS_WHOLE = ["{", "if", "while", "until", "for"];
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
/** Deeper subshells count as the one they are in. */
const MAX_SUBSHELLS = 200;
/** How many texts of one command are read: `x='eval "$x"; eval "$x"'` doubles at every level. */
export const MAX_READS = 10_000;
/** How much text that is in all: here-documents that hold each other are read at every level. */
export const MAX_TEXT = 3_000_000;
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
  /** The operator behind it: `&&`, `|`, a line's end. */
  after: string;
  /** The subshells it runs in, outermost first; each has a working folder of its own. */
  subshells: ReadonlyArray<number>;
  /** Behind a `( … )` or a block: the commands in it, which print what this hands on. */
  group?: ReadonlyArray<Simple>;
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

export const within = (target: string, root: string) =>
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

/** The names of the functions a text defines. */
export const functionsIn = (text: string): ReadonlySet<string> =>
  new Set(
    [...text.matchAll(/(?<![\w-])([\w-]+)\s*\(\s*\)|\bfunction\s+([\w-]+)/g)].map(
      ([, bare, named]) => bare ?? named!,
    ),
  );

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
      else if (c === "#" && /[ \t\n]/.test(chars[i - 1]!)) {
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
          // the shell takes only these for escapes there: `"\d"` keeps its backslash
          if (chars[i + 1] !== "\n")
            add(`${/["\\$`]/.test(chars[i + 1]!) ? "" : "\\"}${quoted(chars[i + 1]!)}`);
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
        // what an open file gives it is not written here
        if (operator === "<&" && !/^[0-]/.test(descriptor[0]))
          tokens.push({ kind: "op", text: "<" }, { kind: "word", text: SPLIT_DOLLAR });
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
      // `|&` is a pipe too
      else if (c === "|" && chars[i] === "&") i += 1;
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
    } else if (c === " " || c === "\t") {
      // no other space ends a word for the shell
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
  let deeper = 0;
  /** What each open subshell or block reads, and the blocks around it: `curl … | { cd x; sh; }`. */
  const inputs: Array<{ readonly from: Simple | undefined; readonly blocks?: number }> = [];
  let blocks = 0;
  /** Where each open group starts; `undefined` for one that a program is given. */
  const starts: Array<number | undefined> = [];
  const close = () => {
    const start = starts.pop();
    // each level holds all that is in it
    return start === undefined || starts.length > MAX_DEPTH ? undefined : commands.slice(start);
  };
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
    after: "",
    subshells: [],
  });
  let current = fresh();
  let documented: Simple | undefined;
  const finish = (operator: string) => {
    // a line may end behind a pipe
    if (
      operator === "\n" &&
      current.from !== undefined &&
      current.words.length + current.redirects.length === 0
    )
      return;
    if (current.words[0] === "function") {
      current.words = current.words.slice(2);
      functionAt ??= blocks;
    }
    if (current.from !== undefined && READS_WHOLE.includes(current.words[0] ?? ""))
      inputs.push({ from: current.from, blocks });
    for (const word of current.words) {
      if (OPENS.includes(word)) {
        blocks += 1;
        starts.push(commands.length);
      } else if (!KEYWORDS.includes(word)) break;
    }
    current.sure =
      subshells.length === 0 && blocks === 0 && !conditional && !["|", "&"].includes(operator);
    current.later = functionAt !== undefined;
    current.after = operator;
    current.subshells = subshells;
    if (CLOSES.includes(current.words[0] ?? "")) {
      blocks -= 1;
      const group = close();
      if (group !== undefined) current.group = group;
      if (functionAt !== undefined && blocks <= functionAt) functionAt = undefined;
      if (blocks <= (inputs.at(-1)?.blocks ?? -1)) inputs.pop();
    }
    const done = current;
    if (done.words.length + done.redirects.length > 0) {
      commands.push(done);
      conditional = ["&&", "||", "|"].includes(operator);
    }
    current = fresh(operator === "|" ? done : inputs.at(-1)?.from);
  };
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]!;
    if (token.kind === "body") (documented = waiting.shift() ?? current).bodies.push(token.text);
    else if (token.kind === "runs") documented?.bodies.push(token.text);
    else if (token.kind === "word") current.words.push(token.text);
    else if (/[<>]/.test(token.text)) {
      const target = tokens[at + 1];
      if (target?.kind !== "word") {
        // `< <(…)`
        if (token.text === "<" && target?.text === "<")
          current.redirects.push({ op: "<", target: SPLIT_DOLLAR });
        continue;
      }
      at += 1;
      if (token.text === "<<") waiting.push(current);
      current.redirects.push({ op: token.text, target: target.text });
    } else if (token.text === "(" && tokens[at + 1]?.text === ")" && current.words.length > 0) {
      // `name() {`: the body's commands are read where they are written
      functionAt ??= blocks;
      current = fresh();
      at += 1;
    } else {
      if (token.text === "(") {
        current.opens = opened + 1;
        inputs.push({ from: current.words.length === 0 ? current.from : undefined });
      }
      if (token.text === ")" && inputs.at(-1)?.blocks === undefined) inputs.pop();
      const isGiven = split(current.words).command.length > 0;
      finish(token.text);
      if (token.text === "(") {
        opened += 1;
        if (subshells.length < MAX_SUBSHELLS) subshells = subshells.concat(opened);
        else deeper += 1;
        starts.push(isGiven ? undefined : commands.length);
      }
      if (token.text === ")") {
        if (deeper > 0) deeper -= 1;
        else subshells = subshells.slice(0, -1);
        const group = close();
        if (group !== undefined) current.group = group;
      }
    }
  }
  finish("");
  return commands;
}

/**
 * The options of a program and the words beside them, as it reads them itself: in a cluster the first
 * of the letters in `valued` takes all that is left, or the next word. A word has no option's name,
 * and a long option's value is known only where `isValued` says it has one.
 */
export function optionsOf(
  args: ReadonlyArray<string>,
  valued: string,
  isValued: (long: string) => boolean = () => false,
): ReadonlyArray<{ readonly option: string; readonly value: string }> {
  const found: Array<{ readonly option: string; readonly value: string }> = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") {
      found.push(...args.slice(at + 1).map((value) => ({ option: "", value })));
      break;
    }
    if (arg.startsWith("--")) {
      const [, option = "", value] = /^([^=]*)(?:=(.*))?$/s.exec(arg)!;
      found.push({ option, value: value ?? (isValued(option) ? (args[++at] ?? "") : "") });
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (let letter = 1; letter < arg.length; letter++) {
        const takes = valued.includes(arg[letter]!);
        const rest = arg.slice(letter + 1);
        const value = takes ? (rest === "" ? (args[++at] ?? "") : rest) : "";
        found.push({ option: `-${arg[letter]}`, value });
        if (takes) break;
      }
    } else found.push({ option: "", value: arg });
  }
  return found;
}

/** Whether a long option is one of these, also cut short: `--del` is `--delete`. */
export const isCut = (arg: string, ...options: ReadonlyArray<string>) => {
  const name = arg.split("=")[0]!;
  return /^--./.test(name) && options.some((option) => option.startsWith(name));
};

/** `{a,b}` is several words. */
export function braces(word: string): ReadonlyArray<string> {
  let words = [word];
  for (let round = 0; round < 5 && word.length < 4096; round++) {
    const next = words.flatMap((one) => {
      const parts = /^(.*?)(?<![$\u0003])\{(?=[^{}]*,)([^{}]*)\}(.*)$/s.exec(one);
      return parts === null
        ? [one]
        : parts[2]!.split(",").map((part) => `${parts[1]}${part}${parts[3]}`);
    });
    if (next.length > 256) break;
    words = next;
  }
  return words;
}

/**
 * The words that are no option, without those behind one: `gh pr --body x comment` may be `comment`,
 * and only the program knows which of its options take a word.
 */
export const withoutValues = (args: ReadonlyArray<string>) =>
  args.filter((arg, at) => !arg.startsWith("-") && !/^-[^=]*$/.test(at === 0 ? "" : args[at - 1]!));

/** The parts of a glob: `**` with its slash, stars, `?`, a `[class]`, or a character of its own. */
export function globParts(glob: string): ReadonlyArray<string> {
  // behind the last `]` no class is looked for
  const end = glob.lastIndexOf("]") + 1;
  return [
    ...(glob.slice(0, end).match(/\*{2,}\/|\*+|\?|\[[!^]?\]?[^\]]*\]|[\s\S]/gu) ?? []),
    ...(glob.slice(end).match(/\*{2,}\/|\*+|\?|[\s\S]/gu) ?? []),
  ];
}

/** Whether a name fits a pattern with `*`, `?` and `[ab]`. It is walked: any text can be a pattern. */
export function fits(pattern: string, name: string): boolean {
  const parts = globParts(pattern);
  const isOne = (part: string, c: string) => {
    if (part === "?") return true;
    if (part.length === 1) return part === c;
    try {
      return new RegExp(`^${part.replace(/^\[!/, "[^").replace(/^(\[\^?)\]/, "$1\\]")}$`).test(c);
    } catch {
      return false;
    }
  };
  let at = 0;
  let star = -1;
  let tried = 0;
  for (let i = 0; i < name.length;) {
    if (parts[at]?.startsWith("*") === true) [star, tried] = [at++, i];
    else if (at < parts.length && isOne(parts[at]!, name[i]!)) [at, i] = [at + 1, i + 1];
    else if (star < 0) return false;
    else [at, i] = [star + 1, ++tried];
  }
  return parts.slice(at).every((part) => part.startsWith("*"));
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

/** The letters of an interpreter's options: those that take code, a value, or the rest of their word. */
const INTERPRETERS: ReadonlyArray<
  readonly [program: RegExp, code: string, value: string, rest: string]
> = [
  [/^python[0-9.]*$/, "cm", "WX", ""],
  [/^(?:node|nodejs|bun|deno)$/, "ep", "rC", ""],
  [/^ruby$/, "e", "rICE", "iFKTWx0"],
  [/^perl$/, "eE", "I", "mMiFDCVx"],
  [/^php$/, "rBRE", "dczSt", ""],
  [/^(?:lua|osascript)$/, "e", "l", ""],
];
const LONG_CODE = /^--(?:eval|print|command)(?:=(.*))?$/s;
const LONG_VALUE =
  /^--(?:rcfile|init-file|require|import|loader|experimental-loader|conditions|input-type|env-file)$/;

/**
 * What a shell or an interpreter is told to run: code on its own line, or a script file. With
 * neither it runs what it reads on its input.
 */
export function interpreted(
  tool: string,
  given: ReadonlyArray<string>,
): { readonly code: ReadonlyArray<string>; readonly file: string | undefined } {
  const shell = SHELLS.includes(tool);
  const [, codes, values, rests] = INTERPRETERS.find(([program]) => program.test(tool)) ?? [
    undefined,
    "",
    "",
    "",
  ];
  const args = /^(?:bun|deno)$/.test(tool) && given[0] === "run" ? given.slice(1) : given;
  const code: Array<string> = [];
  // a shell takes its code after all its options: `bash -ce -o pipefail 'code'`
  let commands = false;
  let input = false;
  let at = 0;
  for (; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "-" || arg === "--") {
      input ||= !shell && (arg === "-" || tool === "php");
      at += 1;
      break;
    }
    if (!/^[-+]./.test(arg)) break;
    if (arg.startsWith("--")) {
      const long = LONG_CODE.exec(arg);
      if (long !== null) code.push(long[1] ?? args[++at] ?? "");
      else if (LONG_VALUE.test(arg)) at += 1;
      continue;
    }
    for (let letter = 1; letter < arg.length; letter++) {
      const c = arg[letter]!;
      const rest = arg.slice(letter + 1);
      if (shell) {
        commands ||= c === "c";
        input ||= c === "s";
        if (c === "o" || c === "O") at += 1;
      } else if (codes.includes(c)) {
        // `node -pe code`
        if (rest !== "" && Array.from(rest).every((next) => codes.includes(next))) continue;
        code.push(rest === "" ? (args[++at] ?? "") : rest);
        break;
      } else if (values.includes(c)) {
        if (rest === "") at += 1;
        break;
      } else if (rests.includes(c)) break;
    }
  }
  const next = args[at];
  if (commands) code.push(next ?? "");
  const reads = input || code.length > 0 || /^\/dev\/(?:stdin|fd\/0)$/.test(next ?? "");
  return { code, file: reads ? undefined : next };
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

/**
 * The absolute path a word names, or `undefined`; a known value is filled in wherever it stands.
 * `resolved` says what a `..` in it does.
 */
export function place(
  raw: string,
  subs: ReadonlyArray<string>,
  state: State,
  resolved: (from: string, word: string) => string = NodePath.resolve,
): string | undefined {
  let word = filledIn(raw, state).replace(
    MARK,
    (text, index) => substituted(subs[Number(index)]!, state) ?? text,
  );
  if (word === "~" || word.startsWith("~/")) word = `${state.where.home}${word.slice(1)}`;
  if (word.startsWith("~") || (state.cwd === undefined && !word.startsWith("/"))) return undefined;
  const resolve = (known: string) => resolved(state.cwd ?? "/", plain(known));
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
