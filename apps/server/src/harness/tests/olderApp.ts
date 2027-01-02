import {
  LEADING_SEPARATOR,
  LIVE_COMMANDS_LINE,
  ownerTextEdits,
  splitLiveCommands,
} from "@t3tools/shared/ownerText";

// An app from before commands were shown word for word can still be open somewhere. What the owner
// allows is what they saw there, so a question it shows otherwise is not asked.

/** The pattern of that app as it stands there, line ends included. Never adjust it. */
const TOKEN =
  /(?<![\w-])(?:smoke-step\s+[0-9a-f]{8}\s+\d+\/\d+|(?:(?:prod-)?smoke-pass|test-ok|go-live\s+[^\s/]+\/\S+)\s+[0-9a-f]{4,64})(?![\p{L}\p{N}_-])(?:…|\.{3})?/giu;
const LAST_SEPARATORS = /[\s·:—–-]+$/u;

/** Where the commands stand, their line above included. */
function blockIn(question: string, count: number) {
  let end = 0;
  for (const line of question.split("\n")) {
    if (line.trim() === LIVE_COMMANDS_LINE) break;
    end += line.length + 1;
  }
  const start = question.indexOf(LIVE_COMMANDS_LINE, end);
  end = start;
  for (let left = count; left >= 0; left -= 1) end = question.indexOf("\n", end + 1);
  return { start, end: question.slice(0, end === -1 ? undefined : end).trimEnd().length };
}

/** Whether that app shows each command of the question as it is. */
export function showsCommandsInOlder(question: string): boolean {
  const { commands } = splitLiveCommands(question);
  if (commands.length === 0) return true;
  // With a fence anywhere before it, that app takes what follows for text again.
  if (commands.some((command) => command.includes("```"))) return false;
  const block = blockIn(question, commands.length);
  for (const { index, 0: token } of question.matchAll(TOKEN)) {
    let start = index;
    let end = index + token.length;
    while (["()", "[]", "``"].includes(`${question[start - 1] ?? ""}${question[end] ?? ""}`)) {
      start -= 1;
      end += 1;
    }
    // Which separators go with it hangs on what else is in its paragraph: here both do.
    start -= LAST_SEPARATORS.exec(question.slice(Math.max(0, start - 200), start))?.[0].length ?? 0;
    end += LEADING_SEPARATOR.exec(question.slice(end))?.[0].length ?? 0;
    if (start < block.end && end >= block.start) return false;
  }
  // In a chat it does not know them for commands, and words them as any other text.
  return ownerTextEdits(commands.join("\n")).length === 0;
}
