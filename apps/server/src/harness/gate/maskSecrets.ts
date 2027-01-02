// Hides secrets in text the gate keeps. It hides too much rather than too little: the owner saw
// the full command when it was asked, and the log only has to say what kind of command it was.

const MASK = "•••";
const MAX_DEPTH = 4;

const NAME =
  "(?:pass|pwd|secret|token|key|auth|cookie|credential|jwt|sessid|(?<![a-z])pw(?![a-z]))";
const HAS_NAME = new RegExp(NAME, "iu");
/** A name, its closing quote or bracket, and what puts a value after it. */
const NAMED_VALUE = new RegExp(
  `${NAME}[\\w.-]{0,64}(?:(?:\\\\*["'\`])?[\\]}]?[ \\t]*(?:=>|[+?:]?=|:)|\\\\*["'\`]\\s*,)`,
  "giu",
);
/** A bare word after which the rest of the command is values: `config set requirepass …`. */
const NAME_WORD =
  /(?:(?<!ssh)pass(?:word|wd|phrase)?|pwd|secrets?|token|cookie|credentials?|(?:_|api|access|private)-?key|_auth|config:set)$|^secrets?\//iu;
const SQL_VALUE = /\b(?:by|password)\s+(?=\\*["'])/giu;
/** `insert into users (email, password) values (…)` */
const SQL_ROW = new RegExp(`${NAME}(?:(?!${NAME})[^;\\n]){0,400}?\\bvalues\\s*(?=\\()`, "giu");
const XML_VALUE = new RegExp(
  `<[\\w:.-]{0,64}${NAME}[\\w.-]{0,64}(?:\\s[^<>]{0,200})?>([^<]+)`,
  "giu",
);
const SCHEME = /\b(?:bearer|basic|digest)[ \t]+(?=\S)/giu;
/** What a command that takes a secret from its input or file is called with. */
const TAKES_SECRET = new RegExp(`${NAME}|login|stdin|^-S$`, "iu");
const USER_OPTION = /^(?:-[A-Za-z]{0,3}[uUE]|--(?:proxy-)?user)$/u;
const USER_ATTACHED = /^(?:-[A-Za-z]{0,3}?[uUE]|--(?:proxy-)?user=)(?=.*[:%])/su;
/** Short options that carry a password, by the program they belong to. */
const SHORT_OPTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:mysql|mariadb|mydumper|sshpass|mongo|7z|login$)/iu, "p"],
  [/^(?:zip|unzip|ssh-keygen|sqlcmd)$/iu, "PN"],
  [/^redis-cli$/iu, "a"],
  [/^(?:security|ldap\w+)$/iu, "w"],
  [/^curl$/iu, "b"],
  [/^openssl$/iu, "kK"],
];
const TOKEN_SHAPES = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/gu,
  /\bgh[a-z]_\w{16,}/gu,
  /\bgithub_pat_\w{16,}/gu,
  /\bgl[a-z]{2,6}-[\w-]{16,}/gu,
  /\bxox[a-z]-[\w-]{10,}/gu,
  /\b(?:sk|pk|rk|whsec|shpat|shpss|npm|hf|dop_v1|re|lin_api|ntn)[_-][\w-]{16,}/gu,
  /\b(?:AKIA|ASIA)[A-Z0-9]{12,}/gu,
  /\bAIza[\w-]{30,}/gu,
  /\bSG\.[\w-]{16,}(?:\.[\w-]*)?/gu,
  /\beyJ[\w-]{10,}(?:\.[\w-]*){0,4}/gu,
  /(?<=hooks\.slack\.com\/)[\w/-]{16,}/gu,
  /(?<=discord(?:app)?\.com\/api\/webhooks\/)[\w/-]{16,}/gu,
  /(?<=\bbot)\d{6,}:[\w-]{20,}/gu,
  /(?<=\b(?:bearer|basic) )(?=[^\s"'`]{0,200}\d)[^\s"'`]{8,}/giu,
];

type Range = readonly [number, number];
/** A piece of the text, unquoted; `at` says where each of its characters stands in the original. */
interface Piece {
  readonly text: string;
  readonly at: ReadonlyArray<number>;
}
interface Word extends Piece {
  readonly start: number;
  readonly end: number;
  /** The operators between the word before and this one. */
  readonly op: string;
  /** What stands in quotes, `$(…)` or backticks: a range of `text`, and of the raw text. */
  readonly sections: ReadonlyArray<{ readonly inner: Range; readonly raw: Range }>;
}

const slice = (piece: Piece, from: number, to: number): Piece => ({
  text: piece.text.slice(from, to),
  at: piece.at.slice(from, to),
});

/** The shell word at `from`. Quotes, escapes and `$(…)` hold it together; a missing end is the text's. */
const readWord = (text: string, from: number, op: string): Word => {
  const open: Array<{ readonly close: string; readonly escapes: boolean }> = [];
  const chars: Array<string> = [];
  const at: Array<number> = [];
  const sections: Array<Word["sections"][number]> = [];
  let inner = 0;
  let raw = 0;
  const keep = (index: number) => {
    chars.push(text[index]!);
    at.push(index);
  };
  const enter = (close: string, index: number, escapes = true) => {
    if (open.length > 0) keep(index);
    else {
      inner = chars.length;
      raw = index + 1;
    }
    open.push({ close, escapes });
  };
  let i = from;
  for (; i < text.length; i++) {
    const char = text[i]!;
    const current = open.at(-1);
    const quoted = current?.close === '"' || current?.close === "'";
    if (char === "\\" && current?.escapes !== false) {
      if (i + 1 >= text.length) break;
      if (text[i + 1] === "\n" && open.length < 2) {
        i++;
        continue;
      }
      // text that is read again keeps its escapes
      if (open.length > 1 || (current !== undefined && !quoted)) keep(i);
      keep(++i);
    } else if (char === current?.close) {
      open.pop();
      if (open.length > 0) keep(i);
      else sections.push({ inner: [inner, chars.length], raw: [raw, i] });
    } else if (current === undefined && /[\s;&|<>)]/u.test(char)) break;
    else if (char === "'" && !quoted) enter("'", i, text[i - 1] === "$" && i > from);
    else if (char === '"' && !quoted) enter('"', i);
    else if (char === "`" && current?.close !== "'") enter("`", i);
    else if (char === "(" && (!quoted || (current.close === '"' && text[i - 1] === "$")))
      enter(")", i);
    else keep(i);
  }
  i = Math.min(i, text.length);
  if (open.length > 0) sections.push({ inner: [inner, chars.length], raw: [raw, i] });
  return { text: chars.join(""), at, start: from, end: i, op, sections };
};

const OPERATOR = /<<<|<<-?|>>|&&|\|\||[;&|<>()\n]/uy;

/** The words of a shell text, its heredoc bodies and its comments. */
const readShell = (text: string) => {
  const words: Array<Word> = [];
  const bodies: Array<{ readonly range: Range; readonly word: number }> = [];
  const comments: Array<Range> = [];
  let heredocs: Array<{ readonly end: string; readonly tabs: boolean; readonly word: number }> = [];
  let op = "";
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    if (char !== "\n" && /\s/u.test(char)) {
      i++;
      continue;
    }
    if (char === "\\" && text[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (char === "#") {
      const end = text.indexOf("\n", i);
      comments.push([i + 1, end === -1 ? text.length : end]);
      i = end === -1 ? text.length : end;
      continue;
    }
    OPERATOR.lastIndex = i;
    const operator = OPERATOR.exec(text)?.[0];
    if (operator === undefined) {
      const word = readWord(text, i, op);
      if (/<<-?$/u.test(op) && !op.endsWith("<<<"))
        heredocs.push({ end: word.text, tabs: op.endsWith("-"), word: words.length });
      words.push(word);
      op = "";
      i = Math.max(word.end, i + 1);
      continue;
    }
    op += operator;
    i += operator.length;
    if (operator !== "\n") continue;
    for (const heredoc of heredocs) {
      const from = i;
      let to = text.length;
      while (i < text.length) {
        const newline = text.indexOf("\n", i);
        const end = newline === -1 ? text.length : newline;
        const line = text.slice(i, end);
        const last = (heredoc.tabs ? line.replace(/^\t+/u, "") : line) === heredoc.end;
        if (last) to = Math.max(from, i - 1);
        i = Math.min(text.length, end + 1);
        if (last) break;
      }
      bodies.push({ range: [from, to], word: heredoc.word });
    }
    heredocs = [];
  }
  return { words, bodies, comments };
};

const lineEnd = (text: string, from: number, limit: number) => {
  const newline = text.indexOf("\n", from);
  return newline === -1 ? limit : Math.min(newline, limit);
};

/** Where the bracket at `from` closes, or the limit. */
const bracketEnd = (text: string, from: number, limit: number) => {
  let depth = 0;
  for (let i = from; i < limit; i++) {
    if (text[i] === "{" || text[i] === "[") depth++;
    else if ((text[i] === "}" || text[i] === "]") && --depth === 0) return i + 1;
  }
  return limit;
};

/** The value at `from` in text that is not shell words: in quotes, brackets, or to the line's end. */
const valueRange = (text: string, from: number, limit: number): Range => {
  const quote = /^\\{0,8}["'`]/u.exec(text.slice(from, from + 9))?.[0];
  if (quote !== undefined) {
    const start = from + quote.length;
    for (
      let i = text.indexOf(quote, start);
      i !== -1 && i < limit;
      i = text.indexOf(quote, i + 1)
    ) {
      if (text[i - 1] === "\\") continue;
      const next = text.slice(i + quote.length, Math.min(limit, i + quote.length + 40));
      // a string that goes on after its quote is masked with its line
      if (/^(?:\s*(?:[+.%"'`\\])|[^\s,;)}\]&|<>])/u.test(next)) break;
      return [start, i];
    }
  } else if (text[from] === "{" || text[from] === "[") {
    return [from, lineEnd(text, bracketEnd(text, from, limit), limit)];
  }
  return [from, lineEnd(text, from, limit)];
};

/** `user:password` before the last `@` of an address. */
const signIn = (address: string): Range | undefined => {
  const scheme = address.indexOf("://");
  const from = scheme === -1 ? address.indexOf(":") + 1 : scheme + 3;
  const to = address.lastIndexOf("@");
  if (from === 0 || to <= from) return undefined;
  if (scheme === -1)
    return address[from] === "/" || address.slice(0, from).includes("@") ? undefined : [from, to];
  return /^[^/?#]*[:@]/u.test(address.slice(from)) ? [from, to] : undefined;
};

type Kind = "command" | "prose";

const secretRanges = (whole: string, kind: Kind): Array<Range> => {
  const found: Array<Range> = [];

  const mark = (piece: Piece, from: number, to: number) => {
    if (to <= from) return;
    // right after the character before it, so an escape goes with what it escapes
    found.push([from === 0 ? piece.at[0]! : piece.at[from - 1]! + 1, piece.at[to - 1]! + 1]);
  };

  /** Rules that read the text as it stands. Without words the text is lines, not shell. */
  const scanText = (piece: Piece, words: ReadonlyArray<Word> | undefined) => {
    const { text } = piece;
    const sections = (words ?? []).flatMap((word) =>
      word.sections.map((section) => ({ raw: section.raw, end: word.end })),
    );
    let next = 0;
    const markValue = (from: number, spaced: boolean, named: string) => {
      if (from >= text.length) return;
      while (next < sections.length && sections[next]!.raw[1] < from) next++;
      const section = sections[next];
      if (section !== undefined && section.raw[0] <= from) {
        const [start, end] = valueRange(text, from, section.raw[1]);
        mark(piece, start, end);
        // the value goes on in the rest of the word
        if (end === section.raw[1]) mark(piece, end + 1, section.end);
      } else if (words === undefined || spaced) {
        const [start, end] = valueRange(text, from, text.length);
        mark(piece, start, end);
      } else {
        const value = readWord(text, from, "");
        const quoted = value.sections[0]?.raw;
        const after = quoted === undefined ? undefined : text[quoted[1] + 1];
        // a JSON string ends at its quote; a shell word goes on
        if (
          quoted?.[0] === from + 1 &&
          (quoted[1] + 1 >= value.end || (/["'`]/u.test(named) && /[,}\]]/u.test(after ?? "")))
        )
          mark(piece, ...quoted);
        else mark(piece, from, value.end);
      }
    };
    for (const pattern of [
      NAMED_VALUE,
      SQL_VALUE,
      SQL_ROW,
      ...(kind === "command" ? [SCHEME] : []),
    ]) {
      next = 0;
      for (const match of text.matchAll(pattern)) {
        const end = match.index + match[0].length;
        const gap = match[0].endsWith("=") ? /[ \t]*/uy : /\s*/uy;
        gap.lastIndex = end;
        const from = end + gap.exec(text)![0].length;
        markValue(from, from > end || pattern !== NAMED_VALUE, match[0]);
      }
    }
    for (const pattern of TOKEN_SHAPES)
      for (const match of text.matchAll(pattern))
        mark(piece, match.index, match.index + match[0].length);
    for (const match of text.matchAll(XML_VALUE)) {
      const end = match.index + match[0].length;
      mark(piece, end - match[1]!.length, end);
    }
    for (const match of text.matchAll(/[^\s"'<>`=,(]+/gu)) {
      const range = signIn(match[0]);
      if (range !== undefined) mark(piece, match.index + range[0], match.index + range[1]);
    }
  };

  const scanWords = (piece: Piece, words: ReadonlyArray<Word>) => {
    /** From a place in a word's own text to its end, with the quotes around it. */
    const markWord = (word: Word | undefined, from = 0) => {
      if (word !== undefined)
        mark(piece, from === 0 ? word.start : word.at[from - 1]! + 1, word.end);
    };
    const splits = (op: string) => /[;|()\n]|&(?!>)/u.test(op.replace(/>&/gu, ">"));
    let shortOptions = "";
    let valuesFollow = false;
    /** The words an `echo` or `printf` prints, until what reads them is known. */
    let printed: Array<Word> | undefined;
    let printing = false;
    for (const [index, word] of words.entries()) {
      const { text, op } = word;
      const starts = index === 0 || splits(op);
      if (starts) {
        shortOptions = "";
        valuesFollow = false;
        if (op !== "|" && op !== "|&") printed = undefined;
      }
      const name = text.slice(text.lastIndexOf("/") + 1);
      if (printed !== undefined && printing && op === "" && !starts) printed.push(word);
      else if (printed !== undefined) {
        printing = false;
        if (TAKES_SECRET.test(text)) for (const shown of printed) markWord(shown);
      }
      if (/^(?:echo|printf)$/u.test(name)) {
        printed = [];
        printing = true;
        // what a command reads as a file is as good as what it reads as input
        valuesFollow = op.endsWith("<(");
      }
      if (valuesFollow || op.endsWith("<<<")) markWord(word);

      const following = words[index + 1];
      const value = following !== undefined && !splits(following.op) ? following : undefined;
      if (/^-[\w.-]+$/u.test(text) && HAS_NAME.test(text)) {
        if (!text.endsWith("-stdin")) markWord(value);
      } else if (
        NAME_WORD.test(text) &&
        !/\s/u.test(text) &&
        (!text.includes("/") || /:_|^secrets?\//iu.test(text))
      ) {
        if (kind === "command") valuesFollow = true;
        else if (value !== undefined && (/\d/u.test(value.text) || value.sections.length > 0))
          markWord(value);
      }

      // a name put together from quotes or escapes, which the text itself does not show
      const assigned = /^[\w.-]+=/u.exec(text)?.[0];
      if (
        assigned !== undefined &&
        HAS_NAME.test(assigned) &&
        !piece.text.slice(word.start, word.end).includes(assigned)
      )
        markWord(word, assigned.length);

      const attached = USER_ATTACHED.exec(text)?.[0].length;
      if (USER_OPTION.test(text) && value !== undefined && /[:%,]/u.test(value.text))
        markWord(value);
      else if (attached !== undefined) markWord(word, attached);

      if (/^-[A-Za-z]/u.test(text) && shortOptions.includes(text[1]!)) {
        if (text.length > 2) markWord(word, 2);
        else markWord(value);
      }
      for (const [program, options] of SHORT_OPTIONS)
        if (program.test(name)) shortOptions += options;

      if (word.sections.length > 0) {
        const range = signIn(text.replace(/^--?[\w-]+=/u, (option) => " ".repeat(option.length)));
        if (range !== undefined && /^\s*[\w+.%-]+:/u.test(text.slice(0, range[0])))
          markWord({ ...word, end: word.at[range[1]]! }, range[0]);
      }
    }
  };

  const scan = (piece: Piece, depth: number) => {
    const { words, bodies, comments } = readShell(piece.text);
    scanText(piece, kind === "command" ? words : undefined);
    scanWords(piece, words);
    for (const { range, word } of bodies) {
      const body = slice(piece, ...range);
      let first = word;
      while (first > 0 && !words[first]!.op.includes("\n")) first--;
      if (words.slice(first, word + 1).some(({ text }) => TAKES_SECRET.test(text)))
        mark(piece, ...range);
      scanText(body, undefined);
      if (depth === MAX_DEPTH) continue;
      scan(body, depth + 1);
      let from = 0;
      for (const line of body.text.split("\n")) {
        scan(slice(body, from, from + line.length), depth + 1);
        from += line.length + 1;
      }
    }
    if (depth === MAX_DEPTH) return;
    for (const range of comments) scan(slice(piece, ...range), depth + 1);
    for (const word of words)
      for (const { inner } of word.sections) {
        const content = slice(word, ...inner);
        if (!/\s/u.test(content.text)) continue;
        scan({ text: content.text, at: content.at.map((index) => piece.at[index]!) }, depth + 1);
      }
  };

  scan({ text: whole, at: Array.from(whole, (_, index) => index) }, 0);
  return found;
};

const hide = (text: string, ranges: ReadonlyArray<Range>) => {
  let result = "";
  let done = 0;
  for (const [from, to] of ranges.toSorted((a, b) => a[0] - b[0])) {
    if (to <= done) continue;
    if (from >= done && !(from === done && done > 0)) result += `${text.slice(done, from)}${MASK}`;
    done = to;
  }
  return result + text.slice(done);
};

/** `text` with every secret in it hidden. A "command" is shell text; "prose" stays readable. */
export const maskSecrets = (text: string, kind: Kind): string =>
  hide(text, secretRanges(text, kind));

/** Hides only what is a secret by its own shape: for text that talks about names and keys. */
export const maskTokens = (text: string): string =>
  hide(
    text,
    [
      ...TOKEN_SHAPES.flatMap((pattern) => [...text.matchAll(pattern)]),
      ...text.matchAll(/(?<=:\/\/[^\s"'<>`/@]{0,200}:)[^\s"'<>`/@]{1,200}(?=@)/gu),
    ].map((match): Range => [match.index, match.index + match[0].length]),
  );
