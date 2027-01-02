// What a command reads on its input, as far as that is known: the text it is given in the command
// itself, or that of a small file of the chat's own. `undefined` is a text nobody can see beforehand.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads small files of the chat's own, as the rest of the gate looks at the disk.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a command's text; no IO.
import * as NodePath from "node:path";

import {
  CLOSES,
  filledIn,
  inside,
  interpreted,
  isDevice,
  place,
  plain,
  read,
  SHELLS,
  split,
  type Simple,
  type State,
} from "./shellText.ts";
import { areOwn, type Fields, jqFields, jsonFields, pythonFields } from "./ticketBody.ts";

/** The files of one command, as they stand when its next part runs. */
export interface Files {
  /** What the command itself wrote, by path; `undefined` when its text is not known. */
  readonly texts: Map<string, string | undefined>;
  /** What a text was before something ran that names its file. */
  readonly last: Map<string, string>;
  /** What may have written a file: the one its output goes to, or any that its words or its code name. */
  readonly writers: Array<{
    readonly path?: string;
    readonly told: string;
    readonly code?: string | undefined;
    readonly program?: { readonly simple: Simple; readonly subs: ReadonlyArray<string> };
  }>;
  /** Something ran that may have changed any file, so the disk says nothing of it yet. */
  changed: boolean;
}
export const noFiles = (): Files => ({
  texts: new Map(),
  last: new Map(),
  writers: [],
  changed: false,
});
type Reader = State & { readonly files: Files };

const MAX_FILE = 1_000_000;
/** A `$` that is text in a file, and no variable. */
const literal = (text: string) => text.replaceAll("$", "\u0002");
const real = (path: string): string => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    const folder = NodePath.dirname(path);
    return folder === path ? path : NodePath.join(real(folder), NodePath.basename(path));
  }
};

/** What stands in a file when the command reads it. */
export function fileText(path: string | undefined, state: Reader): string | undefined {
  if (path === undefined) return undefined;
  if (path === "/dev/null") return "";
  const at = real(path);
  const { files, where } = state;
  if (files.texts.has(at)) return files.texts.get(at);
  const roots = [...where.roots, ...where.roots.map(real), real(where.tempDir)];
  return files.changed || !inside({ ...where, roots }, at) ? undefined : onDisk(at);
}
function onDisk(at: string): string | undefined {
  if (isDevice(at)) return undefined;
  try {
    const stat = NodeFS.statSync(at);
    if (!stat.isFile() || stat.size > MAX_FILE) return undefined;
    const text = NodeFS.readFileSync(at, "utf8");
    return /[\u0000-\u0003]/.test(text) ? undefined : literal(text);
  } catch {
    return undefined;
  }
}

/** They print nothing that goes on, and say nothing of what does. */
const SILENT =
  /^(?:cd|set|export|sleep|true|:|\[|\[\[|test|read|for|case|esac|local|declare|unset|shift|wait)$/;

/** All a command prints, in order. */
function output(simple: Simple, subs: ReadonlyArray<string>, state: Reader): string | undefined {
  const all = (texts: ReadonlyArray<string | undefined>) =>
    texts.includes(undefined) ? undefined : texts.join("\n");
  const { command } = split(simple.words);
  if (simple.group !== undefined && command.length === 0) {
    // what the group sets is not followed, so what hangs on it stays unknown
    const sets = simple.group.flatMap(({ words }) => split(words).assigned.map(({ name }) => name));
    const moves = simple.group.some(({ words }) => /^(?:cd|pushd)$/.test(words[0] ?? ""));
    const own: Reader = {
      ...state,
      cwd: moves ? undefined : state.cwd,
      vars: new Map([...state.vars, ...sets.map((name) => [name, undefined] as const)]),
    };
    return all(
      simple.group.filter(({ after }) => after !== "|").map((part) => output(part, subs, own)),
    );
  }
  const [program, ...words] = command;
  if (program === undefined) {
    const isNothing =
      simple.words.length > 0
        ? !CLOSES.includes(simple.words[0]!)
        : simple.redirects.length > 0 && simple.redirects.every(({ op }) => op.includes(">"));
    return isNothing ? "" : undefined;
  }
  if (SILENT.test(program)) return "";
  if (program === "cat") {
    if (words.some((word) => /^-./.test(word) && word !== "--" && word !== "-u")) return undefined;
    const files = words.filter((word) => word === "-" || !word.startsWith("-"));
    return all(
      (files.length === 0 ? ["-"] : files).map((word) =>
        word === "-" ? textFed(simple, subs, state) : fileText(place(word, subs, state), state),
      ),
    );
  }
  const told = words.map((word) => filledIn(word, state));
  // letters spelled in escapes
  if (told.some((word) => /\\(?:x[\da-f]|[0-7]{2}|u[\da-f])/i.test(word))) return undefined;
  if (program === "echo") {
    const from = told.findIndex((word) => !/^-[neE]+$/.test(word));
    return from < 0 ? "" : told.slice(from).join(" ").replaceAll("\\n", "\n");
  }
  if (program === "printf") {
    const [format = "", ...values] = told[0] === "--" ? told.slice(1) : told;
    const places = format.match(/%[^%]/g) ?? [];
    // a format with fewer places than values starts again
    if (places.some((one) => one !== "%s") || places.length !== values.length) return undefined;
    let next = 0;
    return format
      .replace(/%([s%])/g, (_, kind) => (kind === "%" ? "%" : values[next++]!))
      .replaceAll("\\n", "\n");
  }
  return undefined;
}

/** All a command is given to read, or `undefined` when a part of it is not known, or none is named. */
export function textFed(
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: Reader,
): string | undefined {
  const texts = [
    ...simple.bodies.map((body) => filledIn(body, state)),
    ...simple.redirects.flatMap(({ op, target }) =>
      op === "<<<"
        ? [filledIn(target, state)]
        : op === "<" || op === "<>"
          ? [fileText(place(target, subs, state), state)]
          : [],
    ),
    ...(simple.from === undefined ? [] : [output(simple.from, subs, state)]),
  ];
  return texts.length === 0 || texts.includes(undefined) ? undefined : texts.join("\n");
}
/** Whether it is given anything at all. */
export const isFed = ({ bodies, from, redirects }: Simple) =>
  bodies.length > 0 || from !== undefined || redirects.some(({ op }) => op.startsWith("<"));

/** Keeps what the command writes to a file. */
export function notes(
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: Reader,
  { path, adds }: { readonly path: string; readonly adds: boolean },
): void {
  const at = real(path);
  // what may not run, or adds, leaves what was there
  const before =
    !adds && simple.sure
      ? ""
      : state.files.texts.has(at) || NodeFS.existsSync(at)
        ? fileText(at, state)
        : "";
  const text = output(simple, subs, state);
  if (text === undefined)
    state.files.writers.push({ path: at, told: "", program: { simple, subs } });
  state.files.texts.set(
    at,
    before === undefined || text === undefined ? undefined : `${before}\n${text}`,
  );
}

/** They change no file but where the shell sends what they print. */
const LEAVES_FILES =
  /^(?:\[|\[\[|:|basename|cat|cd|cut|date|diff|dirname|du|echo|esac|exit|export|false|file|for|case|[ef]?grep|head|jq|ls|mysql|mysqlshow|mariadb|printf|psql|pwd|read|realpath|return|set|sleep|sqlite3|stat|tail|test|tr|true|type|uname|unset|wait|wc|which)$/;
const GIT_LEAVES = /^(?:blame|branch|fetch|grep|log|ls-files|rev-parse|show|status)$/;
/** The Python a command runs, from the line, its input or a script of the chat's own. */
function codeOf(
  tool: string,
  args: ReadonlyArray<string>,
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: Reader,
): string | undefined {
  if (!/^python[\d.]*$/.test(tool)) return undefined;
  const { code, file } = interpreted(tool, args);
  const text =
    file !== undefined
      ? fileText(place(file, subs, state), state)
      : code.length > 0
        ? code.map((each) => filledIn(each, state)).join("\n")
        : // its data can come on the input beside the code
          textFed({ ...simple, from: undefined }, subs, state);
  return text === undefined ? undefined : plain(text);
}

interface Sent extends Reader {
  /** Sent as JSON. In a form, what stands behind a `&` is a field of its own. */
  readonly isJson: boolean;
}
/** The fields of the JSON a command prints. */
function printedFields(simple: Simple, subs: ReadonlyArray<string>, state: Sent): Fields {
  const text = output(simple, subs, state);
  if (text !== undefined) return writtenFields(text, state);
  const [program = "", ...args] = split(simple.words).command;
  return state.isJson && NodePath.basename(program) === "jq"
    ? jqFields(args.map((arg) => plain(filledIn(arg, state))))
    : undefined;
}
/** Of a text that leaves nothing to the run. */
const writtenFields = (text: string, { isJson }: Sent): Fields =>
  /[$\u0000\u0003]/.test(text) || (!isJson && text.includes("&"))
    ? undefined
    : jsonFields(plain(text));

/** The fields of the JSON in a file, by its text or by what all that may have written it puts there. */
function fileFields(word: string, subs: ReadonlyArray<string>, state: Sent): Fields {
  const name = NodePath.basename(word);
  if (/[$*?[\u0000-\u0003]/.test(name)) return undefined;
  const path = place(word, subs, state);
  // `$M/a.json` in a folder that only the run knows is known by what the command writes there
  const at = path === undefined || path.includes("…") ? undefined : real(path);
  const known = at === undefined ? undefined : fileText(path, state);
  if (known !== undefined) return writtenFields(known, state);
  const { files } = state;
  const before = () => {
    if (at === undefined) return undefined;
    const text = files.last.get(at) ?? (files.texts.has(at) ? undefined : onDisk(at));
    return text === undefined ? undefined : writtenFields(text, state);
  };
  const all = files.writers.flatMap(({ path: to, told, code, program }): ReadonlyArray<Fields> => {
    if (to === undefined)
      return told.includes(name) || code?.includes(name) === true
        ? [code === undefined || !state.isJson ? undefined : pythonFields(code, name, before)]
        : [];
    return to === at && program !== undefined
      ? [printedFields(program.simple, program.subs, state)]
      : [];
  });
  if (all.includes(undefined)) return undefined;
  const found = all.flatMap((fields) => fields!);
  return found.length > 0 ? found : before();
}

/** Whether what curl is given as its body holds only a ticket's own fields, wherever it stands. */
export function sendsOwnFields(
  body: string,
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: Sent,
): boolean {
  const fieldsOf = (word: string): Fields => {
    const held = filledIn(word, state);
    const [, mark] = /^\u0000(\d+)\u0000$/.exec(held) ?? [];
    if (mark !== undefined) {
      const [script, ...lines] = read(subs[Number(mark)]!);
      return script?.commands.length === 1 && lines.length === 0
        ? printedFields(script.commands[0]!, script.subs, state)
        : undefined;
    }
    if (!held.startsWith("@")) return writtenFields(held, state);
    if (held !== "@-") return fileFields(held.slice(1), subs, state);
    const text = textFed(simple, subs, state);
    if (text !== undefined) return writtenFields(text, state);
    const isPiped = !simple.redirects.some(({ op }) => op.startsWith("<"));
    return simple.from !== undefined && isPiped
      ? printedFields(simple.from, subs, state)
      : undefined;
  };
  return areOwn(fieldsOf(body));
}

/** Notes that a program ran: one that can write files leaves nothing certain of those it names. */
export function ran(
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: Reader,
  tool: string,
  args: ReadonlyArray<string>,
  isDatabase: boolean,
): void {
  const { files } = state;
  const words = args.map(plain);
  if (
    isDatabase ||
    LEAVES_FILES.test(tool) ||
    (tool === "git" &&
      GIT_LEAVES.test(words.find((word) => !word.startsWith("-")) ?? "") &&
      !words.some((word) => word.startsWith("--output")))
  )
    return;
  files.changed = true;
  const told = words.join(" ");
  const code = codeOf(tool, words, simple, subs, state);
  // what is gone is not sent, what is sent by `@name` it leaves as it is, and a shell's own text is read too
  const isRead = SHELLS.includes(tool) && interpreted("sh", words).code.length > 0;
  if (tool !== "rm" && !isRead)
    files.writers.push({
      told: [told.replace(/(?<!\S)@\S+/g, ""), ...simple.bodies].join(" "),
      code,
    });
  for (const [at, text] of files.texts)
    if (/[*?[]/.test(told) || told.includes(NodePath.basename(at))) {
      if (text !== undefined) files.last.set(at, text);
      files.texts.set(at, undefined);
    }
}
