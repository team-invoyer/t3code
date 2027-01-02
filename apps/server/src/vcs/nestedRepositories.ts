import * as Context from "effect/Context";

/**
 * Whether the server's git may work in a repository that lies inside the one it was called for. A
 * submodule is such a repository too, so it shows by its commit only: no edits in it, no
 * checkpoint of it.
 */
export const EntersNestedRepositories = Context.Reference<boolean>(
  "t3/vcs/nestedRepositories/EntersNestedRepositories",
  { defaultValue: () => false },
);

const IGNORES = "--ignore-submodules";
const BY_ITS_COMMIT = [`${IGNORES}=dirty`];
const STAYS_OUT = "--no-recurse-submodules";
/** After a switch git lists what is changed here, nested repositories included, unless quiet. */
const SWITCHES_ONLY = ["--quiet", STAYS_OUT];
/**
 * What goes into a nested repository, and the switches that keep it out. Switches, not settings: a
 * `.gitmodules` beats those.
 */
const KEPT_OUT: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["status", BY_ITS_COMMIT],
  ["diff", BY_ITS_COMMIT],
  ["diff-files", BY_ITS_COMMIT],
  ["diff-index", BY_ITS_COMMIT],
  ["fetch", [STAYS_OUT]],
  ["pull", [STAYS_OUT]],
  ["checkout", SWITCHES_ONLY],
  ["switch", SWITCHES_ONLY],
]);
/** Git's own options that take the next argument. */
const TAKES_NEXT: ReadonlySet<string> = new Set([
  "-c",
  "-C",
  "--attr-source",
  "--config-env",
  "--exec-path",
  "--git-dir",
  "--namespace",
  "--super-prefix",
  "--work-tree",
]);

/** Where the command stands, behind git's own options. */
export const commandAt = (args: ReadonlyArray<string>): number => {
  let at = 0;
  while (args[at]?.startsWith("-") === true) at += TAKES_NEXT.has(args[at]!) ? 2 : 1;
  return at;
};

export function withoutNestedWork(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const at = commandAt(args);
  // It always goes inside, and may start nothing there.
  if (args[at] === "submodule") return ["-c", "core.fsmonitor=false", ...args];
  const switches = KEPT_OUT.get(args[at] ?? "");
  if (switches === undefined) return args;
  const end = args.indexOf("--", at);
  const options = args.slice(at + 1, end === -1 ? undefined : end);
  if (options.includes(IGNORES) || options.includes(`${IGNORES}=all`)) return args;
  return [
    ...args.slice(0, at + 1),
    ...switches,
    ...options.filter((option) => !option.startsWith(`${IGNORES}=`)),
    ...(end === -1 ? [] : args.slice(end)),
  ];
}

/** A repository inside, as an index entry has its mode; `link` names a part kept in another file. */
const MODE = Buffer.from([0x00, 0x00, 0xe0, 0x00]);
const PART = Buffer.from("link");
/** False for nearly every index, which then needs no listing. */
export const mayHoldGitlinks = (index: Uint8Array): boolean => {
  const bytes = Buffer.from(index.buffer, index.byteOffset, index.length);
  return bytes.includes(MODE) || bytes.includes(PART);
};

/** The paths of repositories inside that an index knows, from `ls-files --stage -z`. */
export const gitlinksIn = (listing: string): ReadonlyArray<string> =>
  listing
    .split("\0")
    .flatMap((entry) =>
      entry.startsWith("160000 ") ? [entry.slice(entry.indexOf("\t") + 1)] : [],
    );
