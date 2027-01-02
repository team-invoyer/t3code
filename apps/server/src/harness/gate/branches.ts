// Whose branch a git command changes. Every copy of a repository shares its branches with the main
// folder and with the copies of all other tickets, so a wrong name there loses somebody else's work.
import { headAt, isAgents } from "./gitPush.ts";
import type { OutsideChange } from "./outside.ts";
import { isCut, within, type WorkRoots } from "./shellText.ts";

/** Whether one of these options is given: `letters` in a cluster (`-qfd`), `words` also cut short. */
const has = (rest: ReadonlyArray<string>, letters: RegExp, ...words: ReadonlyArray<string>) =>
  rest.some((arg) =>
    arg.startsWith("--") ? isCut(arg, ...words) : /^-[a-z]/i.test(arg) && letters.test(arg),
  );
/** Whether an option of a push has its value in the next word. */
const takesNext = (arg: string) =>
  /^-[a-z]*o$/.test(arg) ||
  (!arg.includes("=") && isCut(arg, "--push-option", "--receive-pack", "--exec", "--repo"));
/** What is given beside options; `valued` ones have their value behind them. */
const names = (rest: ReadonlyArray<string>, valued: (arg: string) => boolean = () => false) =>
  rest.filter((arg, index) => !arg.startsWith("-") && !valued(rest[index - 1] ?? ""));
/** The name behind an option, or in one word with it. */
const behind = (rest: ReadonlyArray<string>, option: RegExp) =>
  rest.flatMap((arg, index) => {
    const found = option.exec(arg);
    return found === null ? [] : [found[1] || rest[index + 1]];
  });

/** The branches a git command moves, replaces or deletes; `undefined` for one its text does not name. */
function changed(command: string, rest: ReadonlyArray<string>): ReadonlyArray<string | undefined> {
  const orUnknown = (found: ReadonlyArray<string>) => (found.length === 0 ? [undefined] : found);
  const force = has(rest, /f/, "--force");
  switch (command) {
    case "branch": {
      if (has(rest, /r/, "--remotes")) return [];
      const named = names(rest);
      const deletes = has(rest, /D/) || (force && has(rest, /d/, "--delete"));
      if (deletes || has(rest, /m/i, "--move")) return orUnknown(named);
      if (has(rest, /C/) || (force && has(rest, /c/, "--copy"))) return [named.at(-1)];
      return force ? [named[0]] : [];
    }
    case "update-ref":
      return [has(rest, /^$/, "--stdin") ? undefined : names(rest, (arg) => arg === "-m")[0]];
    case "checkout":
      return behind(rest, /^-[a-z]*?B(.*)$/);
    case "switch":
      return behind(rest, /^(?:-[a-z]*?C|--force-c[a-z]*(?:=|$))(.*)$/);
    case "fetch":
    case "pull":
      return names(rest)
        .slice(1)
        .filter((spec) => spec.includes(":") && (force || spec.startsWith("+")))
        .map((spec) => spec.slice(spec.indexOf(":") + 1));
    default:
      return [];
  }
}

/** Where a push goes, as the other side will name it; `here` when that is a folder of this Mac. */
const pushed = (rest: ReadonlyArray<string>) => {
  const [remote = "", ...specs] = names(rest, (arg) => arg === "tag" || takesNext(arg));
  return {
    here: /^(?:[./~]|file:)/.test(remote),
    targets: specs
      .filter((spec) => spec !== "tag")
      .map((spec) => spec.replace(/^\+/, "").replace(/^[^:]*:/, "")),
  };
};

/** Whether a push forces or deletes, on a host: nobody is asked about that, the owner does it. */
export function takesFromHost(rest: ReadonlyArray<string>): boolean {
  const [remote = "", ...specs] = names(rest, takesNext);
  return (
    !/^(?:[./~]|file:)/.test(remote) &&
    (has(
      rest,
      /^-[a-z]*[fd]/,
      "--force",
      "--force-with-lease",
      "--mirror",
      "--prune",
      "--delete",
    ) ||
      specs.some((spec) => /^(?:\+|:.)/.test(spec)))
  );
}

const CODE = /(?<![A-Z0-9])[A-Z]+-\d+(?![A-Z0-9])(?:-\d+(?![A-Z0-9]))?/gi;
const codes = (text: string) => (text.match(CODE) ?? []).map((code) => code.toUpperCase());
/** What the text of a command leaves open. */
const OPEN = /[$\u0000-\u0003*?[{]|^-$|@\{/;

const says = (what: string): OutsideChange => ({
  path: undefined,
  deletes: false,
  says: `It changes ${what}.`,
});

/**
 * What the owner reads before a command changes a branch that is not the chat's: another ticket's,
 * or the main one here. Only for a chat that works in a copy, and only in a repository it shares.
 * A push to a remote's main branch is judged by the owner's own hook, and an unclear one by the gate.
 */
export function branchChange(
  command: string,
  rest: ReadonlyArray<string>,
  /** Where git stands, when that is known. */
  folder: string | undefined,
  where: WorkRoots,
): OutsideChange | undefined {
  const [own, project] = where.roots;
  if (own === undefined || project === undefined || !within(own, project)) return undefined;
  const { here, targets } =
    command === "push" ? pushed(rest) : { here: true, targets: changed(command, rest) };
  if (targets.length === 0) return undefined;
  const head = folder === undefined ? undefined : headAt(folder);
  if (head !== undefined && isAgents(where, head.repository)) return undefined;
  // Not by the branch it stands on now: the chat can give that one any name.
  const mine = codes(`${own.slice(project.length)} ${where.own?.ticket ?? ""}`);
  for (const target of targets) {
    const name = target?.replace(/^(?:refs\/)?heads\//, "");
    if (name === "HEAD" || name?.startsWith("refs/")) continue;
    const theirs = codes(name ?? "");
    if (theirs.some((code) => mine.some((one) => code === one || code.startsWith(`${one}-`))))
      continue;
    if (name === undefined || OPEN.test(name)) {
      if (!here) continue;
      return says("a branch, and which one can't be told");
    }
    if (theirs.length > 0 && where.own?.branches.has(name)) continue;
    if (theirs.length > 0) return says(`${name}, a branch of another ticket`);
    if (here && ["main", "master", head?.main].includes(name))
      return says(`${name}, the project's main branch`);
  }
  return undefined;
}
