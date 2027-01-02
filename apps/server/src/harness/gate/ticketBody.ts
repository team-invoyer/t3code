// Which fields a ticket is sent, read from the JSON itself or from what writes it: inline Python or
// jq earlier in the same command. `undefined` is a body whose fields can't all be seen.

/** What a ticket holds for the work itself. The rest of it, such as its status, the client sees. */
const WORK_FIELDS =
  /^(?:internal_\w+|flowchart|description|gameplan|scope|acceptance_criteria|test_qa_plan|estimated_hours)$/;
export type Fields = ReadonlyArray<string> | undefined;
export const areOwn = (fields: Fields) =>
  fields !== undefined && fields.length > 0 && fields.every((field) => WORK_FIELDS.test(field));

const TEXTS = {
  json: /"(?:[^"\\]|\\[^])*"/y,
  jq: /"(?:[^"\\]|\\[^(])*"/y,
  python:
    /"""(?:[^"\\]|\\[^]|"(?!""))*"""|'''(?:[^'\\]|\\[^]|'(?!''))*'''|"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'/y,
} as const;
type Kind = keyof typeof TEXTS;
/** What the sticky `pattern` finds at this place. */
const at = (pattern: RegExp, text: string, from: number) => {
  pattern.lastIndex = from;
  return pattern.exec(text);
};

/** The names an object is written with, and where it ends. */
function objectAt(text: string, from: number, kind: Kind) {
  if (text[from] !== "{") return undefined;
  const names: Array<string> = [];
  let depth = 0;
  let isName = true;
  for (let i = from + 1; i < text.length;) {
    const c = text[i]!;
    if (/\s/.test(c)) i += 1;
    else if (isName && depth === 0 && c !== "}") {
      const quoted = at(TEXTS[kind], text, i)?.[0];
      // `{scope}` and `{$scope}` are that field in jq
      const name =
        quoted?.replace(/^(?:"""|'''|["'])|(?:"""|'''|["'])$/g, "") ??
        (kind === "jq" ? at(/\$?([A-Za-z_]\w*)/y, text, i)?.[1] : undefined);
      if (name === undefined || name.includes("\\")) return undefined;
      const end = i + (quoted ?? at(/\$?\w+/y, text, i)![0]).length;
      const next = at(/\s*([:,}]?)/y, text, end)!;
      if (next[1] !== ":" && (kind !== "jq" || next[1] === "")) return undefined;
      names.push(name);
      isName = false;
      i = end + next[0].length - (next[1] === ":" ? 0 : 1);
    } else if (c === '"' || (c === "'" && kind !== "json")) {
      const held = at(TEXTS[kind], text, i);
      if (held === null) return undefined;
      i += held[0].length;
    } else if (c === "#" && kind !== "json") return undefined;
    else {
      if ("([{".includes(c)) depth += 1;
      else if (")]}".includes(c) && --depth < 0)
        return c === "}" ? { names, end: i + 1 } : undefined;
      else if (c === "," && depth === 0) isName = true;
      i += 1;
    }
  }
  return undefined;
}

/** The fields of a body that is written out. */
export function jsonFields(text: string): Fields {
  try {
    const fields: unknown = JSON.parse(text);
    return fields !== null && typeof fields === "object" && !Array.isArray(fields)
      ? Object.keys(fields)
      : undefined;
  } catch {
    const from = text.search(/\S/);
    const found = objectAt(text, from, "json");
    return found !== undefined && /^\s*$/.test(text.slice(found.end)) ? found.names : undefined;
  }
}

/** The fields of the object a jq program ends with. */
export function jqFields(args: ReadonlyArray<string>): Fields {
  const words: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (/^--(?:raw|slurp)?(?:arg|argjson|file)$/.test(arg)) i += 2;
    else if (/^-[ncMSa]+$|^--(?:null-input|compact-output|sort-keys|ascii-output)$/.test(arg))
      continue;
    else if (arg.startsWith("-")) return undefined;
    else words.push(arg);
  }
  const [program = ""] = words;
  let from = program.search(/\S/);
  let depth = 0;
  // what stands behind the last `|` is what it prints
  for (let i = from; i >= 0 && i < program.length;) {
    const c = program[i]!;
    const held = c === '"' ? at(TEXTS.jq, program, i) : undefined;
    if (held === null || c === "#") return undefined;
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) depth -= 1;
    else if (c === "|" && depth === 0) from = i + 1 + program.slice(i + 1).search(/\S|$/);
    i += held?.[0].length ?? 1;
  }
  const found = objectAt(program, from, "jq");
  return found !== undefined && /^\s*$/.test(program.slice(found.end)) ? found.names : undefined;
}

/** Ways of inline Python to change a file whose text they don't show. */
const WRITES_UNSEEN =
  /\.write\w*\s*\(|\bfile\s*=|\b(?:shutil|subprocess|getattr|setattr|eval|exec|globals|__\w+__)\b|\bos\.(?!environ\b|path\b|getenv\b)|\b(?:import|as)\s+dumps?\b|\bjson\s*(?:\.\w+\s*)?=(?!=)/;
const WRITES = /\.write|\bdump\b|["'][rbt]*[wax][bt+]*["']/;
/**
 * The fields of the JSON that inline Python writes to `file`; none when it only reads that file.
 * `held` is what the file says before.
 */
export function pythonFields(code: string, file: string, held: () => Fields): Fields {
  if (!WRITES.test(code)) return [];
  const dumps = [...code.matchAll(/\bjson\.dump\(\s*/g)];
  if (
    dumps.length === 0 ||
    WRITES_UNSEEN.test(code) ||
    code.split(/\bdump\b/).length !== dumps.length + 1
  )
    return undefined;
  const all = dumps.map((call): Fields => {
    const from = call.index + call[0].length;
    const found = objectAt(code, from, "python");
    if (found !== undefined) return at(/\s*,/y, code, found.end) === null ? undefined : found.names;
    const name = at(/([A-Za-z_]\w*)\s*,/y, code, from)?.[1];
    return name === undefined ? undefined : variableFields(code, name, file, held);
  });
  return all.includes(undefined) ? undefined : all.flatMap((fields) => fields!);
}

/** The fields of a variable that is given an object or what the file says, and then single fields. */
function variableFields(code: string, name: string, file: string, held: () => Fields): Fields {
  const fields: Array<string> = [];
  let isSet = false;
  for (const use of code.matchAll(new RegExp(String.raw`(?<![\w.'"])${name}(?![\w'"])\s*`, "g"))) {
    const end = use.index + use[0].length;
    const given = at(/=(?!=)\s*/y, code, end);
    const key = at(/\[\s*(?:'([^'\\\n]*)'|"([^"\\\n]*)")\s*\]\s*(=(?!=))?/y, code, end);
    if (given !== null) {
      const from = end + given[0].length;
      const found = objectAt(code, from, "python");
      const loaded = at(/json\.load\(\s*open\(([^()\n]*)\)\s*\)/y, code, from);
      const after = found?.end ?? (loaded === null ? 0 : from + loaded[0].length);
      if (at(/[^\S\n]*(?:[;\n]|$)/y, code, after) === null) return undefined;
      // the one file it names
      const files = [...code.matchAll(/['"]([^'"\n]*\.json)['"]/g)];
      const isOwn =
        files.length > 0 &&
        files.every(([, each]) => each!.slice(each!.lastIndexOf("/") + 1) === file);
      const some = found?.names ?? (loaded !== null && isOwn ? held() : undefined);
      if (some === undefined) return undefined;
      fields.push(...some);
      isSet = true;
    } else if (key !== null) {
      if (key[3] !== undefined) fields.push(key[1] ?? key[2]!);
    }
    // handed on or changed as a whole
    else if (at(/\.(?:get|items|keys|values)\(|,\s*open\(/y, code, end) === null) return undefined;
  }
  return isSet ? fields : undefined;
}
