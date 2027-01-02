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
  isDevice,
  place,
  plain,
  split,
  type Simple,
  type State,
} from "./shellText.ts";

/** The files of one command, as they stand when its next part runs. */
export interface Files {
  /** What the command itself wrote, by path; `undefined` when its text is not known. */
  readonly texts: Map<string, string | undefined>;
  /** Something ran that may have changed any file, so the disk says nothing of it yet. */
  changed: boolean;
}
export const noFiles = (): Files => ({ texts: new Map(), changed: false });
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
  if (files.changed || isDevice(path) || !inside({ ...where, roots }, at)) return undefined;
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
  state.files.texts.set(
    at,
    before === undefined || text === undefined ? undefined : `${before}\n${text}`,
  );
}

/** They change no file but where the shell sends what they print. */
const LEAVES_FILES =
  /^(?:\[|\[\[|:|basename|cat|cd|cut|date|diff|dirname|du|echo|esac|exit|export|false|file|for|case|[ef]?grep|head|jq|ls|mysql|mysqlshow|mariadb|printf|psql|pwd|read|realpath|return|set|sleep|sqlite3|stat|tail|test|tr|true|type|uname|unset|wait|wc|which)$/;
const GIT_LEAVES = /^(?:blame|branch|fetch|grep|log|ls-files|rev-parse|show|status)$/;
/** Notes that a program ran: one that can write files leaves nothing certain of those it names. */
export function ran(
  tool: string,
  args: ReadonlyArray<string>,
  isDatabase: boolean,
  files: Files,
): void {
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
  for (const at of files.texts.keys())
    if (/[*?[]/.test(told) || told.includes(NodePath.basename(at))) files.texts.set(at, undefined);
}
