/** What agents put between a token or ticket code and the text after it. */
export const LEADING_SEPARATOR = /^[\s·:—–-]+/;

/** A part of a written text and what the owner reads in its place. */
export interface OwnerTextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * The owner's sign-off rules find these in the written text; they say nothing to a reader. Agents
 * also cut the hash short when they only talk about it.
 */
const TOKEN =
  /(?<![\w-])(?:smoke-step\s+[0-9a-f]{8}\s+\d+\/\d+|(?:(?:prod-)?smoke-pass|test-ok|go-live\s+[\w.-]+\/[\w./-]+)\s+[0-9a-f]{4,64})(?![\p{L}\p{N}_-])(?:…|\.{3})?/giu;
// Unnamed groups: Hermes' matchAll yields matches without `groups`.
const GAP = String.raw`(?:[^\S\r\n]+|-)`;
/** What follows the word on its line where it means the test: "smoke run", "smoke is green". */
const OF_A_TEST = String.raw`${GAP}(?:(?:re)?runs?|ran|steps?|checks?|pass(?:ed)?|fail(?:s|ed|ures?)?|results?|reports?|rounds?|suites?|scripts?|plans?|rules?|pictures?|skill|gate|questions?|evidence|sign-?offs?|fix(?:es)?|findings?|pending|first|again|not run|(?:is|was) (?:done|over|green|red|finished|open|pending|running|confirmed))`;
// One run at a time takes the blanks, or a long one is read again from each of its places.
const ITS_RESULT = String.raw`(?:[^\S\r\n]*[:·=\p{Pd}])?[^\S\r\n]*(?:pass|fail|not run|green|red|done|\d+\/\d+)`;
const ENDS = String.raw`(?![\p{L}\p{N}_])`;
/**
 * The test itself and no other word: a client may sell smoked fish, smoke detectors or a smoke
 * tester. The group is the word that says "test" already, and takes the place of both.
 */
const THE_TEST = new RegExp(
  [
    // "the unit test smoke": it says so before.
    String.raw`(?<=(?<![\p{L}\p{N}_])tests?)${GAP}smoke(?:${GAP}tests?|(?![\s/-]*[\p{L}\p{N}]))${ENDS}`,
    String.raw`(?<![\p{L}\p{N}_-])smoke${GAP}(test(?!er)\p{L}*)${ENDS}`,
    String.raw`(?<![\p{L}\p{N}_-])smoke(?=(?:${OF_A_TEST}|${ITS_RESULT})${ENDS})`,
    // "Skip smoke", then the sentence ends or goes on with "now". Only at the word itself it looks back.
    String.raw`(?=smoke)(?<=(?<![\p{L}\p{N}_])(?:start|skip|run|rerun|repeat|finish|pre|post)${GAP})smoke(?=[^\S\r\n]*(?:$|[\r\n.,;:!?)\]]|(?:now|later)${ENDS}))`,
  ].join("|"),
  "giu",
);

/** A path, an address, a file, a flag or a branch: another word there would name something else. */
const NAME =
  /[_\\@=]|:\/\/|^(?:~|\.|--)|\/[^/]+\/|\.\p{L}{2,}\/|\.\p{L}\w*$|^(?:feature|feat|fix|chore|hotfix|release)\//iu;
const NAME_START = /[^\s"'`()[\]<>,;]*$/u;
const NAME_END = /^[^\s"'`()[\]<>,;]*/u;

const ENDS_WITH_SEPARATOR = /(?:^|[([\n·:—–-])\s*$/u;
const LAST_SEPARATORS = /[\s·:—–-]+$/u;
const BLANK_TO_THE_END = /\s*$/uy;
const SEPARATORS_HERE = /[\s·:—–-]*/uy;
/** What stands at a place of the text, without a copy of all that follows it. */
function readAt(pattern: RegExp, text: string, place: number): string | null {
  pattern.lastIndex = place;
  return pattern.exec(text)?.[0] ?? null;
}

/** Under this line a question lists what the owner allows to run on a live system, word for word. */
export const LIVE_COMMANDS_LINE = "Commands on the live system:";
/**
 * That line and the commands under it, as `splitLiveCommands` finds them. In a Markdown paragraph
 * their two spaces are gone, so there all that follows counts. Of several line ends before it only
 * the first is a start, or a long run would be read again from each.
 */
const LIVE_COMMANDS = new RegExp(
  String.raw`^(?<!^[^\S\n]+?)[^\S\n]*${LIVE_COMMANDS_LINE}[^\S\n]*(?:(?:\n {2}\S[^\n]*)+|(?:\n[^\S\n]*\S[^\n]*)+)`,
  "gmu",
);

/** What looks like nothing or like a plain space, or turns the reading direction. */
const NOT_VISIBLE =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;

/** Whether the owner can see all of what they are asked to allow; nothing else may be allowed. */
export const liveCommandsShownWhole = (commands: ReadonlyArray<string>): boolean =>
  commands.length <= 20 &&
  commands.every((command) => command.length <= 1_000 && !NOT_VISIBLE.test(command));

/**
 * What a question asks the owner to allow on a live system, as the script that asks prints it, and
 * what else it says. Only what stands in `commands` may run there.
 */
export function splitLiveCommands(question: string): {
  readonly commands: ReadonlyArray<string>;
  readonly besides: string;
} {
  const lines = question.split(/\r?\n/u);
  const at = lines.findIndex((line) => line.trim() === LIVE_COMMANDS_LINE);
  const after = at === -1 ? [] : lines.slice(at + 1);
  const end = after.findIndex((line) => !/^ {2}\S/u.test(line));
  const commands = end === -1 ? after : after.slice(0, end);
  return commands.length === 0
    ? { commands, besides: question }
    : {
        commands: commands.map((line) => line.trim()),
        besides: lines.filter((_, place) => place < at || place > at + commands.length).join("\n"),
      };
}

/** Looking further back for every word would read a long text over and over. */
const AROUND = 200;
const lookBack = (text: string, end: number) => text.slice(Math.max(0, end - AROUND), end);

const isUpper = (word: string) => word === word.toUpperCase();

/** `text` with the capitals of `like`. */
function inCaseOf(like: string, text: string): string {
  if (isUpper(like)) return text.toUpperCase();
  return isUpper(like[0]!) ? text[0]!.toUpperCase() + text.slice(1) : text;
}

function tokenEdit(text: string, index: number, token: string): OwnerTextEdit {
  let start = index;
  let end = index + token.length;
  while (["()", "[]", "``"].includes(`${text[start - 1] ?? ""}${text[end] ?? ""}`)) {
    start -= 1;
    end += 1;
  }
  const before = lookBack(text, start);
  if (readAt(BLANK_TO_THE_END, text, end) !== null) {
    start -= LAST_SEPARATORS.exec(before)?.[0].length ?? 0;
  } else if (ENDS_WITH_SEPARATOR.test(before)) end += readAt(SEPARATORS_HERE, text, end)!.length;
  else start -= /\s*$/u.exec(before)![0].length;
  return { start, end, text: "" };
}

/** Whether a text may hold anything that the owner reads differently; quick for the many that do not. */
export const mayDiffer = (text: string): boolean => /smok|test-ok|go-live/iu.test(text);

const CODE_OR_COMMAND = /```[\s\S]*?(?:```|$)|(?<!\\)`[^`\n]+`|(?<![\p{L}\p{N}_])\/[\w:-]+/gu;

interface Span {
  readonly start: number;
  readonly end: number;
}

/** Which of these is the first that ends after a place. Both they and the places go forward only. */
function firstAfter(spans: ReadonlyArray<Span>): (place: number) => number {
  let at = 0;
  return (place) => {
    while (at < spans.length && spans[at]!.end <= place) at += 1;
    return at;
  };
}

/** What differs between what an agent wrote and `ownerText`, in order. */
export function ownerTextEdits(text: string): ReadonlyArray<OwnerTextEdit> {
  if (!mayDiffer(text)) return [];
  const spansOf = (pattern: RegExp): ReadonlyArray<Span> =>
    Array.from(text.matchAll(pattern), ({ index, 0: { length } }) => ({
      start: index,
      end: index + length,
    }));
  const commands = spansOf(LIVE_COMMANDS);
  const code = spansOf(CODE_OR_COMMAND);
  const commandsAfter = firstAfter(commands);
  const codeAfter = firstAfter(code);
  const tokens = Array.from(text.matchAll(TOKEN)).flatMap(({ index, 0: token }) => {
    const end = index + token.length;
    const next = commandsAfter(index);
    const nextStart = commands[next]?.start ?? Infinity;
    if (nextStart < end) return [];
    const edit = tokenEdit(text, index, token);
    // A code span that is nothing but its token goes as a whole; of any other nothing goes.
    for (let at = codeAfter(index); at < code.length && code[at]!.start < end; at += 1) {
      if (edit.start > code[at]!.start || edit.end < code[at]!.end) return [];
    }
    const start = Math.max(edit.start, commands[next - 1]?.end ?? 0);
    // What is left of this line must not run into the line above the commands: that stands alone.
    const isWholeLine = start === 0 || text[start - 1] === "\n";
    return {
      ...edit,
      start,
      end: Math.min(edit.end, isWholeLine ? nextStart : Math.max(end, nextStart - 1)),
    };
  });
  const kept = [tokens, commands, code].map((spans) => ({ spans, after: firstAfter(spans) }));
  const edits = [...tokens];
  for (const { index, 0: match, 1: test } of text.matchAll(THE_TEST)) {
    const end = index + match.length;
    if (kept.some(({ spans, after }) => (spans[after(index)]?.start ?? Infinity) < end)) continue;
    const name =
      NAME_START.exec(lookBack(text, index))![0] +
      NAME_END.exec(text.slice(index, index + AROUND))![0];
    if (NAME.test(name.replace(/[.:!?]+$/u, ""))) continue;
    const word = /^smoke/iu.exec(match)?.[0];
    edits.push({
      start: index,
      end,
      text: word === undefined ? "" : inCaseOf(word, test ?? "test"),
    });
  }
  return edits.sort((left, right) => left.start - right.start);
}

/** So much is read again in all. Nobody writes that many tokens in one another. */
const MOST_READ = 2_000_000;

/** One token can stand inside another, and what is left of the two is a token again. */
function untilSettled<Text>(first: Text, length: number, step: (text: Text) => Text | null): Text {
  let text = first;
  for (let read = 0; read <= MOST_READ; read += length) {
    const next = step(text);
    if (next === null) break;
    text = next;
  }
  return text;
}

export const withoutTokens = (text: string): string =>
  untilSettled(text, text.length, (left) => {
    const next = left.replace(TOKEN, "");
    return next === left ? null : next;
  });

export const isSignOffToken = (text: string): boolean =>
  withoutTokens(text.trim()) === "" && text.trim() !== "";

/** What is left to show of a text that is nothing but its token: the step or the hash. */
export const bareToken = (text: string) =>
  text.replace(/(?:prod-)?smoke-(?:step|pass)\s+|(?:test-ok|go-live)\s+|[`()[\]]/giu, "").trim();

export function applyOwnerTextEdits(text: string, edits: ReadonlyArray<OwnerTextEdit>): string {
  let shown = "";
  let from = 0;
  for (const edit of edits) {
    shown += text.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  return shown + text.slice(from);
}

/**
 * What an agent writes for the owner, or in their name: a test is called a test, and the sign-off
 * tokens go. Every other word stays, and so do code and the names of commands. What a client,
 * Invoyer or the owner wrote is shown as it stands and never comes here. What goes back to an agent
 * or is compared stays as it was written.
 */
export function ownerText(text: string): string {
  if (!mayDiffer(text)) return text;
  const shown = untilSettled(text, text.length, (left) => {
    const edits = ownerTextEdits(left);
    return edits.length === 0 ? null : applyOwnerTextEdits(left, edits);
  });
  return shown.trim() === "" ? bareToken(text) : shown;
}

/** What is shown of each part of one text, also where a phrase or a token spans several. */
export const ownerTextParts = (parts: ReadonlyArray<string>): ReadonlyArray<string> =>
  untilSettled(parts, parts.join("").length, (left) => {
    const edits = ownerTextEdits(left.join(""));
    return edits.length === 0 ? null : editedParts(left, edits);
  });

function editedParts(
  parts: ReadonlyArray<string>,
  edits: ReadonlyArray<OwnerTextEdit>,
): ReadonlyArray<string> {
  const editsAfter = firstAfter(edits);
  let start = 0;
  return parts.map((text) => {
    const end = start + text.length;
    let shown = "";
    let from = start;
    for (let at = editsAfter(start); at < edits.length && edits[at]!.start < end; at += 1) {
      const edit = edits[at]!;
      const first = Math.max(edit.start, start);
      shown += text.slice(from - start, first - start) + (first === edit.start ? edit.text : "");
      from = Math.min(edit.end, end);
    }
    shown += text.slice(from - start);
    start = end;
    return shown;
  });
}
