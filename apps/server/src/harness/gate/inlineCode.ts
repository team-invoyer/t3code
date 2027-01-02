// Reads code that is written on a command line or in a here-document (`python3 -c …`, `node -e …`):
// the paths and addresses it puts together, and which servers it visibly sends something to.

/** The programs whose inline code is read. */
export const CODE = /^(python[0-9.]*|node|nodejs|bun|deno|ruby|php|perl)$/;

/** A string of the code, by its number, once `strings` has taken it out. */
export const TAKEN = String.raw`\u0001(\d+)\u0001`;
/** The home folder, as inline code says it. */
const CODE_HOME = [
  String.raw`(?:\bpathlib\.)?\bPath\.home\(\)`,
  String.raw`(?:require\((?:'(?:node:)?os'|"(?:node:)?os")\)\.|\bos\.|\b)homedir\(\)`,
  String.raw`\bDir\.home\b`,
  String.raw`\bprocess\.env\.HOME\b`,
  String.raw`(?:\bos\.environ(?:\.get)?|\b(?:os\.)?getenv|\bprocess\.env|\bENV(?:\.fetch)?|\$_(?:SERVER|ENV))[\[(]\s*(?:'HOME'|"HOME")\s*[\])]`,
].join("|");
/** Calls that give back the path or the address they are given. */
const SAME_PATH = String.raw`\b(?:(?:pathlib\.)?Path|str|(?:os\.)?fspath|(?:os\.path\.)?(?:expanduser|abspath|realpath)|path\.(?:resolve|normalize)|File\.expand_path|(?:new )?URL|URI(?:\.parse)?)`;
const joined = (left: string, right: string) =>
  `${left.replace(/\/$/, "")}/${right.replace(/^\//, "")}`;

/**
 * Inline code with its strings taken out, and the paths it builds from written parts put together:
 * `Path.home() / 'x'`, `process.env.HOME + '/x'` and `os.path.join('~', 'x')` are `~/x`. A `+` stays
 * behind a string that is followed by a part that is not written out.
 */
export function strings(raw: string): {
  readonly text: string;
  readonly values: ReadonlyArray<string>;
} {
  const values: Array<string> = [];
  const take = (value: string) => `\u0001${values.push(value) - 1}\u0001`;
  const each = (pattern: string) => new RegExp(pattern, "g");
  const value = (index: string) => values[Number(index)]!;
  let text = raw
    .replaceAll("\u0001", "")
    .replace(each(String.raw`[$#]?\{\s*(?:${CODE_HOME})\s*\}`), "~")
    .replaceAll("$ENV{HOME}", "~")
    .replace(each(CODE_HOME), "'~'")
    .replace(/(?:\b[rbfu])?(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g, (_, _quote, held: string) =>
      take(held),
    );
  for (let round = 0; round < 20; round++) {
    const next = text
      .replace(each(String.raw`(?:${SAME_PATH}|(?<![\w.\])]))\(\s*${TAKEN}\s*\)`), (_, index) =>
        take(value(index)),
      )
      .replace(each(String.raw`${TAKEN}\s*([+./])\s*${TAKEN}`), (_, left, by, right) =>
        take(by === "/" ? joined(value(left), value(right)) : value(left) + value(right)),
      )
      .replace(each(String.raw`${TAKEN}\.joinpath\(\s*${TAKEN}\s*\)`), (_, left, right) =>
        take(joined(value(left), value(right))),
      )
      .replace(
        each(String.raw`(?<!\u0001\.)(?:\b\w+\.){0,3}\bjoin\(\s*${TAKEN}\s*(,\s*|\))`),
        (_, index, end) => (end === ")" ? take(value(index)) : `${take(value(index))} / (`),
      )
      .replace(
        each(String.raw`${TAKEN}\s*/\s*(?=[\w(])(?!\(\s*\u0001)`),
        (_, index) => `${take(joined(value(index), ""))} + `,
      );
    if (next === text || values.length > 10_000) break;
    text = next;
  }
  return { text, values };
}

/** A call that sends by its name: `requests.post(address, …)`, `Net::HTTP.post_form(…)`. */
const SENDS = /^(?:post|put|patch|delete|post_form|post_json|postForm)$/;
/** A call that reads or sends, by what else it is given. */
const REACHES =
  /^(?:get|request|Request|fetch|urlopen|urlretrieve|axios|got|ajax|open|file_get_contents)$/;
/** A call that only names a server; whether something is sent there is said by another one. */
const CONNECTS = /^(?:HTTPS?Connection|curl_init|curl_setopt)$/;
const CONNECTION_SENDS =
  /\bHTTP::(?:Post|Put|Patch|Delete)\b|\.(?:post|put|patch|delete|send_request)\s*\(|\bCURLOPT_(?:POST|POSTFIELDS|CUSTOMREQUEST|UPLOAD|INFILE)\b/;
const METHOD = /^(?:POST|PUT|PATCH|DELETE)$/i;
/** What carries a body, as a named argument or as a key. */
const BODY = "(?:data|json|body|files|content|form|form_params|multipart|formData)";
const NAMED_BODY = new RegExp(String.raw`^\s*${BODY}\s*=(?!=)(?!\s*(?:None|null)\b)`);
const KEYED_BODY = new RegExp(String.raw`[{,[(]\s*${BODY}\s*(?::|=>)`);
const BODY_KEY = new RegExp(`^${BODY}$`);
/** What goes into the address or beside it, whatever its keys are called. */
const NO_BODY = /\b(?:params|query|headers)\s*:\s*\{[^{}]*\}/g;
/** Where a file's content or a command's output is read. */
const READS_FILE =
  /\b(?:open|readFile(?:Sync)?|read_text|read_bytes|file_get_contents|fopen|check_output|exec(?:File)?Sync|shell_exec|popen)\s*\(|\b(?:File|IO)\.(?:binread|read)\b/;
/** `os.environ["GITHUB_TOKEN"]`, `process.env.API_KEY`, `apiToken`. */
const SECRET = /token|secret|passw|passphrase|credential|(?:api|access|private)_?key/i;
/** What is longer is not followed. */
const MAX_CALL = 20_000;
const MAX_CALLS = 2_000_000;
const MAX_NAMES = 50;

const taken = (before: string, after = "") => new RegExp(`${before}${TAKEN}${after}`, "g");
const CALL = /\b(\w+)(\s*\(|[ \t]+(?=\u0001))/g;
const ADDRESS_FIRST = taken(
  String.raw`^\s*(?:url\s*=\s*)?(?:(?:new\s+)?(?:URL|URI(?:\.parse)?)\s*\(\s*)?`,
);
const ADDRESS_KEYED = taken(String.raw`\b(?:url|uri|hostname|host)\s*[:=]\s*`);
const KEY = taken("", String.raw`\s*(?::|=>)`);
const ASKED = taken(String.raw`\.(?:put)?request\(\s*`);

export interface CodeReach {
  readonly host: string;
  readonly sends?: true;
  /** Nothing is sent, but the address carries a file's content or a secret. */
  readonly reads?: true;
}

/** The text up to where its brackets close or, for a statement, up to its end. */
function upTo(text: string, from: number, statement: boolean): string {
  let depth = 0;
  const end = Math.min(text.length, from + MAX_CALL);
  for (let at = from; at < end; at++) {
    const c = text[at]!;
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c) && --depth < 0) return text.slice(from, at);
    else if (statement && depth === 0 && /[;\n]/.test(c)) return text.slice(from, at);
  }
  return text.slice(from, end);
}

/** The arguments of a call, split at the commas between them. */
function argumentsOf(call: string): ReadonlyArray<string> {
  const found: Array<string> = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < call.length; at++) {
    const c = call[at]!;
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) depth -= 1;
    else if (c === "," && depth === 0) {
      found.push(call.slice(from, at));
      from = at + 1;
    }
  }
  return [...found, call.slice(from)];
}

/** The server a written-out address names; one that a name fills in is not written out. */
function serverIn(address: string): string | undefined {
  const authority = /^https?:\/\/([^/?#]*)/i.exec(address)?.[1] ?? "";
  const host = authority.slice(authority.lastIndexOf("@") + 1).replace(/:\d*$/, "");
  return /^[\w.-]+$/.test(host) ? host.toLowerCase() : undefined;
}

/** Fills in the addresses that are kept under a name: `API = "https://x"; post(f"{API}/y")`. */
function addressesFilledIn(raw: string): string {
  let code = raw;
  const kept = /\b([A-Za-z_]\w*)\s*:?=\s*[bfru]?(['"`])(https?:\/\/[^'"`\s{}]*)\2/g;
  for (const [, name, , address] of [...raw.matchAll(kept)].slice(0, MAX_NAMES))
    code = code
      .replace(new RegExp(String.raw`[$#]?\{\s*\$?${name}\s*\}`, "g"), () => address!)
      .replace(
        new RegExp(String.raw`(?<![\w.'"\x60/])\$?${name}\b(?!\s*:?=(?!=))`, "g"),
        () => `'${address}'`,
      );
  return code;
}

/**
 * The servers that inline code itself names and visibly sends to: with a method that sends, with a
 * body, or with a file's content or a secret in the address. A plain read is none.
 */
export function codeReaches(raw: string): ReadonlyArray<CodeReach> {
  if (!/https?:\/\/|HTTPS?Connection|Net::HTTP|\bhost/.test(raw)) return [];
  const { text, values } = strings(addressesFilledIn(raw));
  const value = (index: string | undefined) => values[Number(index)];
  const held = (part: string) => [...part.matchAll(taken(""))].map(([, index]) => value(index)!);
  const shown = (part: string) => part.replace(taken(""), (_, index) => `'${value(index)}'`);
  const definitions = new Map<string, string>();
  /** What a name is given: `d = …` or `with … as d`. */
  const given = (name: string): string => {
    if (!definitions.has(name)) definitions.set(name, definition(name));
    return definitions.get(name)!;
  };
  const definition = (name: string): string => {
    const set = new RegExp(String.raw`(?<![\w.])\$?${name}\s*:?=(?![=>])`).exec(text);
    if (set !== null) return upTo(text, set.index + set[0].length, true);
    return new RegExp(String.raw`\bwith\b([^\n]{0,500}?)\s+as\s+${name}\b`).exec(text)?.[1] ?? "";
  };
  const known = new Map<string, boolean>();
  const nameCarries = (name: string, depth: number): boolean => {
    const key = `${depth} ${name}`;
    if (!known.has(key)) known.set(key, carries(given(name), depth));
    return known.get(key)!;
  };
  const carries = (part: string, depth = 0): boolean =>
    READS_FILE.test(shown(part)) ||
    SECRET.test(shown(part)) ||
    (depth < 2 &&
      [...part.matchAll(/(?<![\w.])\$?([A-Za-z_]\w*)\b(?!\s*[(=])/g)]
        .slice(0, MAX_NAMES)
        .some(([, name]) => nameCarries(name!, depth + 1)));
  /** An argument that makes the call send: a method, a body, or the options that hold one. */
  const sends = (part: string, followed = false): boolean => {
    if (NAMED_BODY.test(part)) return true;
    const name = /^\s*\$?([A-Za-z_]\w*)\s*$/.exec(part)?.[1];
    if (name !== undefined) return !followed && sends(given(name), true);
    if (!/^\s*(?:method\s*=|(?:\w+\s*)?[{[(])/.test(part)) return false;
    const options = part.replace(NO_BODY, "");
    return (
      held(options).some((each) => METHOD.test(each)) ||
      KEYED_BODY.test(options) ||
      [...options.matchAll(KEY)].some(([, index]) => BODY_KEY.test(value(index)!))
    );
  };

  const connectionSends =
    CONNECTION_SENDS.test(text) ||
    [...text.matchAll(ASKED)].some(([, index]) => METHOD.test(value(index)!));
  const found: Array<CodeReach> = [];
  let left = MAX_CALLS;
  for (const call of text.matchAll(CALL)) {
    const [whole, name = "", opens = ""] = call;
    const connects =
      CONNECTS.test(name) ||
      (/^(?:new|start)$/.test(name) &&
        text.slice(Math.max(0, call.index - 10), call.index) === "Net::HTTP.");
    if (!SENDS.test(name) && !REACHES.test(name) && !connects) continue;
    const inner = upTo(text, call.index + whole.length, !opens.includes("("));
    left -= inner.length;
    if (left < 0) break;
    const args = argumentsOf(inner);
    if (connects) {
      const option = name === "curl_setopt";
      if (option && !/\bCURLOPT_URL\b/.test(args[1] ?? "")) continue;
      const named = held(args[option ? 2 : 0] ?? "")[0] ?? "";
      const host = serverIn(/^https?:/i.test(named) ? named : `http://${named}`);
      if (host !== undefined && connectionSends) found.push({ host, sends: true });
      continue;
    }
    const method = /^\s*\u0001\d+\u0001\s*$/.test(args[0]!) && METHOD.test(held(args[0]!)[0]!);
    const at = method ? 1 : 0;
    const [first] = (args[at] ?? "").matchAll(ADDRESS_FIRST);
    const [keyed] = first === undefined ? inner.matchAll(ADDRESS_KEYED) : [];
    const address = value((first ?? keyed)?.[1]) ?? "";
    const host = serverIn(
      keyed === undefined || /^https?:/i.test(address) ? address : `http://${address}`,
    );
    if (host === undefined) continue;
    const others = args.filter((_, index) => index !== at || first === undefined);
    // `urlopen(address, body)`
    const body =
      /^(?:urlopen|Request)$/.test(name) &&
      /^\s*(?!None\b|\w+\s*=|\{)\w[^]*[(\u0001]/.test(args[at + 1] ?? "");
    if (SENDS.test(name) || method || body || others.some((part) => sends(part))) {
      found.push({ host, sends: true });
      continue;
    }
    const beside = first === undefined ? "" : args[at]!.replace(first[0], "");
    const inserted = [...address.matchAll(/[$#]?\{([^{}]*)\}/g)].map(([, part]) => part!);
    const params = others.filter((part) => /^\s*params\s*=/.test(part));
    if ([beside, ...inserted, ...params].some((part) => carries(part)))
      found.push({ host, reads: true });
  }
  return found;
}
