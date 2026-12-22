// oxlint-disable-next-line effecttsgo/node-builtin-import -- plain path arithmetic on a command's text; no IO.
import * as NodePath from "node:path";

import {
  assemble,
  deletable,
  inside,
  isDevice,
  KEYWORDS,
  MARK,
  MAX_DEPTH,
  namesFile,
  place,
  plain,
  SHELLS,
  startState,
  tokenize,
  type Simple,
  type State,
  type WorkRoots,
} from "./confined.ts";

// What a command plainly changes outside the session's folder, its project's worktrees and temp
// folders: the owner is asked about it. The other half of `confined.ts`: that one proves work stays
// inside, this one finds what leaves. A target it cannot work out is not reported, and a program
// that is not listed here (a package manager with its caches) is not judged.

const DELETERS = ["rm", "rmdir", "unlink"];
/** Every file they are given changes. */
const CHANGERS = ["touch", "mkdir", "tee", "truncate"];
/** Their first argument is a mode or an owner. */
const MODES = ["chmod", "chown", "chgrp"];
/** Only the last file they are given changes. */
const COPIERS = ["cp", "ln", "install", "rsync"];
const EDITORS = ["sed", "perl"];
const CODE = /^(python[0-9.]*|node|bun|deno|ruby|php)$/;
const WRAPPERS = [
  "sudo",
  "doas",
  "env",
  "command",
  "builtin",
  "nohup",
  "nice",
  "exec",
  "time",
  "timeout",
  "xargs",
];
const GIT_CHANGES =
  "add am apply checkout cherry-pick clean commit gc merge mv pull rebase reset restore revert rm switch".split(
    " ",
  );
const IN_PLACE = /^(-[nprslaeEu0-9]*i|--in-place)/;

// Inline code: a call that writes or deletes, given a path that is written out.
const LITERAL = String.raw`[rbfu]?(['"\x60])([^'"\x60\n]+)\1`;
const FS = String.raw`(?:\b(?:os|shutil|fs|fsp|fsPromises|promises|File|FileUtils)|require\([^()]*\)(?:\.promises)?)\.`;
const CODE_DELETES = new RegExp(
  String.raw`(?:${FS}(?:remove|unlink|rmdir|removedirs|rm|rm_rf|delete)(?:Sync)?|\b(?:rmtree|rmSync|unlinkSync|rmdirSync|unlink))\(\s*${LITERAL}`,
  "g",
);
const CODE_WRITES = [
  String.raw`(?:${FS}(?:mkdir|makedirs|truncate|chmod|chown|rename|replace|move|write|utimes)(?:Sync)?|\b(?:writeFile|appendFile|mkdir|createWriteStream|chmod|rename)(?:Sync)?|\bfile_put_contents)\(\s*${LITERAL}`,
  String.raw`\bopen(?:Sync)?\(\s*${LITERAL}\s*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]`,
  String.raw`(?:${FS}(?:copy\w*|move|rename|replace|cp|symlink|link)|\b(?:copyFile|cp|rename|symlink))(?:Sync)?\([^,()]+,\s*${LITERAL}`,
].map((pattern) => new RegExp(pattern, "g"));
const PATH_WRITES = new RegExp(
  String.raw`${LITERAL}\.(?:write_text|write_bytes|unlink|touch|mkdir|rmdir|rename|replace|open\(\s*['"][^'"]*[wax+])`,
  "g",
);

/** The first path the command plainly changes outside the roots, or `undefined`. */
export function changesOutside(command: string, where: WorkRoots): string | undefined {
  try {
    return walk(command, startState(where, false), 0);
  } catch {
    // text the shell itself would refuse, such as an open quote
    return undefined;
  }
}

/** The file a tool call names, when it lies outside the roots. */
export function fileOutside(file: string, where: WorkRoots): string | undefined {
  const target = NodePath.resolve(where.cwd, file.replace(/^~(?=\/|$)/, where.home));
  return inside(where, target) ? undefined : target;
}

function walk(text: string, state: State, depth: number): string | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const subs: Array<string> = [];
  const folders = new Map<number, string | undefined>();
  const outer = state.cwd;
  let top = outer;
  for (const simple of assemble(tokenize(text, subs, false), state)) {
    // a `cd` in a subshell ends with it
    const shell = simple.subshells.at(-1);
    const parent = simple.subshells.slice(0, -1).findLast((id) => folders.has(id));
    state.cwd =
      shell === undefined
        ? top
        : folders.has(shell)
          ? folders.get(shell)
          : parent === undefined
            ? top
            : folders.get(parent);
    const found = judge(simple, subs, state, depth);
    if (found !== undefined) return found;
    if (shell === undefined) top = state.cwd;
    else folders.set(shell, state.cwd);
  }
  state.cwd = top;
  return undefined;
}

const child = (state: State): State => ({ ...state, vars: new Map(state.vars) });
const first = <A, B>(items: ReadonlyArray<A>, find: (item: A) => B | undefined): B | undefined => {
  for (const item of items) {
    const found = find(item);
    if (found !== undefined) return found;
  }
  return undefined;
};

function judge(
  simple: Simple,
  subs: ReadonlyArray<string>,
  state: State,
  depth: number,
): string | undefined {
  const at = (word: string) => place(word, subs, simple, state);
  const changed = (word: string) => {
    const target = at(word);
    return target === undefined || inside(state.where, target) || isDevice(target)
      ? undefined
      : target;
  };
  const deleted = (word: string) => {
    const target = at(word);
    return target === undefined || deletable(state.where, target) ? undefined : target;
  };
  const targets = simple.redirects.map(({ target }) => target);
  for (const word of [...simple.words, ...targets]) {
    for (const mark of word.split("\u0000").filter((_, index) => index % 2 === 1)) {
      const found = walk(subs[Number(mark)]!, child(state), depth + 1);
      if (found !== undefined) return found;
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
  if (words.length === 0) {
    for (const [name, value] of assigned)
      state.vars.set(name, namesFile(value) ? at(value) : undefined);
  }
  if (words[0] !== "[[") {
    const written = simple.redirects.filter(({ op }) => op.includes(">"));
    const found = first(written, ({ target }) => changed(target));
    if (found !== undefined) return found;
  }
  while (words.length > 0 && WRAPPERS.includes(NodePath.basename(words[0]!))) {
    words = words.slice(1);
    for (;;) {
      if (/^-[ugnIPL]$/.test(words[0] ?? "")) words = words.slice(2);
      else if (/^(-.*|\w+=.*|[0-9.]+[smhd]?)$/s.test(words[0] ?? "")) words = words.slice(1);
      else break;
    }
  }
  const [program, ...args] = words;
  if (program === undefined) return undefined;
  const tool = NodePath.basename(program);
  const files = args.filter((arg) => !arg.startsWith("-") && arg !== "");
  const valueOf = (...names: ReadonlyArray<string>) => {
    const index = args.findIndex((arg) => names.includes(arg));
    if (index >= 0) return args[index + 1];
    return args
      .find((arg) => names.some((name) => arg.startsWith(`${name}=`)))
      ?.replace(/^[^=]*=/, "");
  };

  if (tool === "cd") {
    const target = args.find((arg) => !arg.startsWith("-"));
    state.cwd =
      target !== undefined ? at(target) : args.length === 0 ? state.where.home : undefined;
    return undefined;
  }
  if (tool === "for") {
    const places = args.slice(2).map((word) => (namesFile(word) ? at(word) : undefined));
    const left = places.find((target) => target !== undefined && !inside(state.where, target));
    state.vars.set(args[0] ?? "", left ?? places[0]);
    return undefined;
  }
  const inputs = [
    ...simple.bodies,
    ...simple.redirects.filter(({ op }) => op === "<<<").map(({ target }) => target),
  ];
  if (tool === "eval" || tool === "trap")
    return walk(plain(tool === "eval" ? args.join(" ") : (args[0] ?? "")), child(state), depth + 1);
  if (SHELLS.includes(tool)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
    const scripts = flag < 0 ? (files.length > 0 ? [] : inputs) : [args[flag + 1] ?? ""];
    return first(scripts, (body) =>
      MARK.test(body) ? undefined : walk(plain(body), child(state), depth + 1),
    );
  }
  if (CODE.test(tool)) {
    const flag = args.findIndex((arg) => /^(-\w*[cepr]|--eval|--print)$/.test(arg));
    return first(flag < 0 ? inputs : [args[flag + 1] ?? ""], (code) =>
      codeChanges(plain(code), state),
    );
  }
  if (DELETERS.includes(tool)) return first(files, deleted);
  if (CHANGERS.includes(tool)) return first(files, changed);
  if (MODES.includes(tool))
    return first(args.some((arg) => /^-[rwxXst]+$/.test(arg)) ? files : files.slice(1), changed);
  if (tool === "mv") {
    const into = valueOf("-t", "--target-directory");
    const sources = into === undefined ? files.slice(0, -1) : files.filter((file) => file !== into);
    return first(sources, deleted) ?? changed(into ?? files.at(-1) ?? ".");
  }
  if (COPIERS.includes(tool)) {
    const into =
      valueOf("-t", "--target-directory") ?? (files.length > 1 ? files.at(-1) : undefined);
    return into === undefined ? undefined : changed(into);
  }
  if (tool === "dd")
    return first(
      args.filter((arg) => arg.startsWith("of=")),
      (arg) => changed(arg.slice(3)),
    );
  if (EDITORS.includes(tool)) {
    if (!args.some((arg) => IN_PLACE.test(arg))) return undefined;
    const scripts = args.flatMap((arg, index) => (/^-\w*[ef]$/.test(arg) ? [index + 1] : []));
    if (scripts.length === 0) return first(files.slice(1), changed);
    return first(
      args.filter((arg, index) => !arg.startsWith("-") && arg !== "" && !scripts.includes(index)),
      changed,
    );
  }
  if (tool === "tar") {
    const mode =
      args.find(
        (arg, index) => (index === 0 || arg.startsWith("-")) && /^-?[a-zA-Z]+$/.test(arg),
      ) ?? "";
    const extracts = mode.includes("x") || args.includes("--extract");
    if (extracts) return changed(valueOf("-C", "--directory") ?? ".");
    const archive =
      /[cru]/.test(mode) && mode.endsWith("f")
        ? args[args.indexOf(mode) + 1]
        : valueOf("-f", "--file");
    return /[cru]/.test(mode) && archive !== undefined && archive !== "-"
      ? changed(archive)
      : undefined;
  }
  if (tool === "find") {
    const options = args.findIndex((arg) => /^[-(!]/.test(arg) && !/^-[HLPEXdsx]+$/.test(arg));
    const starts = args
      .slice(0, options < 0 ? undefined : options)
      .filter((arg) => !arg.startsWith("-"));
    const searched = starts.length > 0 ? starts : ["."];
    if (args.includes("-delete")) return first(searched, changed);
    const run = args.findIndex((arg) => /^-(exec|ok)(dir)?$/.test(arg));
    if (run < 0) return undefined;
    const command = args.slice(run + 1).filter((arg) => arg !== ";" && arg !== "+");
    const runs = NodePath.basename(command[0] ?? "");
    const changesFound =
      [...DELETERS, ...CHANGERS, ...MODES, "mv"].includes(runs) ||
      (EDITORS.includes(runs) && command.some((arg) => IN_PLACE.test(arg)));
    const found = changesFound ? first(searched, changed) : undefined;
    // `{}` is what was found
    const others = command.map((arg) => arg.replaceAll("{}", `${searched[0]}/{}`));
    return (
      found ??
      judge({ ...simple, words: others, redirects: [], bodies: [] }, subs, child(state), depth)
    );
  }
  if (tool === "git") return gitChanges(args, changed);
  return undefined;
}

function gitChanges(args: ReadonlyArray<string>, changed: (word: string) => string | undefined) {
  let folder = ".";
  let at = 0;
  for (; args[at]?.startsWith("-"); at++) {
    if (args[at] === "-C") folder = args[at + 1] ?? ".";
    if (["-C", "-c"].includes(args[at]!)) at += 1;
  }
  const [command = "", ...rest] = args.slice(at);
  const named = rest.filter((arg) => !arg.startsWith("-"));
  if (command === "init") return changed(named[0] ?? folder);
  if (command === "clone") return changed(named[1] ?? folder);
  const changes =
    GIT_CHANGES.includes(command) ||
    (command === "stash" && !["list", "show"].includes(rest[0] ?? "")) ||
    (command === "branch" && rest.some((arg) => /^-[dDmMfcC]$/.test(arg)));
  return changes ? changed(folder) : undefined;
}

function codeChanges(raw: string, state: State): string | undefined {
  // `Path('x')` and `expanduser('~/x')` are the path they are given
  let code = raw
    .replace(
      /(?:\b(?:pathlib\.)?Path|\b(?:os\.path\.)?expanduser)\(\s*([rbfu]?(['"])[^'"\n]*\2)\s*\)/g,
      "$1",
    )
    .replaceAll(".expanduser()", "");
  for (const [, name, value] of code.matchAll(
    /\b([A-Za-z_]\w*)\s*=\s*([rbfu]?(['"`])[^'"`\n]*\3)\s*(?=[;\n)]|$)/g,
  )) {
    code = code.replace(new RegExp(String.raw`\b${name}\b(?=\s*[,)]|\.\w+\()`, "g"), () => value!);
  }
  const target = (literal: string) =>
    /^(\/|~|\.)/.test(literal)
      ? NodePath.resolve(state.cwd ?? "/", literal.replace(/^~(?=\/|$)/, state.where.home))
      : undefined;
  const left = (literal: string, may: typeof inside) => {
    const file = literal.startsWith(".") && state.cwd === undefined ? undefined : target(literal);
    return file === undefined || isDevice(file) || may(state.where, file) ? undefined : file;
  };
  return (
    first([...code.matchAll(CODE_DELETES)], (match) => left(match[2]!, deletable)) ??
    first(
      [...CODE_WRITES, PATH_WRITES].flatMap((pattern) => [...code.matchAll(pattern)]),
      (match) => left(match[2]!, inside),
    )
  );
}
