// oxlint-disable t3code/no-wall-clock-in-tests -- the time itself is what is tested: a pattern that reads a run anew from each of its places takes seconds here, and a few milliseconds otherwise
import { describe, expect, it } from "vite-plus/test";

import { htmlTextBlocks } from "./htmlTextBlocks.ts";
import { stripApprovalLines } from "./approvalLines.ts";
import { ownerMarkdown } from "./ownerMarkdown.ts";
import {
  bareToken,
  isSignOffToken,
  LEADING_SEPARATOR,
  liveCommandsShownWhole,
  mayDiffer,
  ownerText,
  ownerTextEdits,
  ownerTextParts,
  splitLiveCommands,
  withoutTokens,
} from "./ownerText.ts";

const LONGEST = 200_000;
const MOST_MS = 200;

const FUNCTIONS: Readonly<Record<string, (text: string) => unknown>> = {
  LEADING_SEPARATOR: (text) => LEADING_SEPARATOR.exec(text),
  bareToken,
  htmlTextBlocks,
  isSignOffToken,
  liveCommandsShownWhole: (text) => liveCommandsShownWhole([text]),
  mayDiffer,
  // The Markdown library itself takes long for a run of dashes or brackets.
  ownerMarkdown: (text) => ownerMarkdown(text.slice(0, LONGEST / 20)),
  ownerText,
  ownerTextEdits,
  ownerTextParts: (text) => ownerTextParts(text.match(/[\s\S]{1,8}/gu) ?? []),
  splitLiveCommands,
  stripApprovalLines,
  withoutTokens,
};

const WORDS = [
  "smoke",
  "test smoke",
  "skip",
  "smoke-pass abcd1234",
  "smoke-step ab12cd34 1/3",
  "go-live a/b",
  "test-ok",
  "Commands on the live system:",
  "`",
];
const RUNS = [
  " ",
  "\t",
  "\n",
  "\r",
  " \r",
  "\u2028",
  "-",
  "–",
  ".",
  "a",
  "1",
  "[",
  "(",
  "`",
  "/",
  "<",
];
/** The same again and again, which is compared with one another. */
const REPEATED = [
  "smoke test ",
  "`a` smoke test ",
  "`a` smoke-pass abcd1234 ",
  "Commands on the live system:\n  a\n\nsmoke-pass abcd1234\n",
  "approve ",
  "approve\nsmoke-pass 1\n",
  "go-live a/",
  '<a href="https://example.test">a</a>',
];

const long = (part: string, length = LONGEST) => part.repeat(Math.ceil(length / part.length));
const TEXTS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    RUNS.flatMap((run) => [
      [`${JSON.stringify(run)} before a word`, `${long(run)}smoke test`],
      [`${JSON.stringify(run)} after a word`, `smoke${long(run)}x`],
      [
        `${JSON.stringify(run)} between the words`,
        WORDS.map((word) => `${word}${long(run, LONGEST / 10)}`).join("x "),
      ],
    ]),
  ),
  ...Object.fromEntries(REPEATED.map((part) => [JSON.stringify(part), long(part)])),
  "tokens in one another": `${long("smoke-pass (", LONGEST / 2)}smoke-pass abcd1234${long(") abcd1234", LONGEST / 2)}`,
  "tokens in a row": `${long("smoke-pass ", LONGEST / 2)}${long("abcd1234 ", LONGEST / 2)}`,
  "links to different pages": Array.from(
    { length: LONGEST / 28 },
    (_, page) => `<a href="https://x${page}">a</a>`,
  ).join(""),
};

/** The best of three: another program can hold up one of them. */
function shortest(run: () => unknown): number {
  let best = Infinity;
  for (let round = 0; round < 3 && best > MOST_MS; round += 1) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return Math.round(best);
}

describe("a long text", () => {
  it.each(Object.keys(FUNCTIONS))("is read by %s in a time that grows with its length", (name) => {
    const slow = Object.entries(TEXTS).flatMap(([what, text]) => {
      const ms = shortest(() => FUNCTIONS[name]!(text));
      return ms > MOST_MS ? [`${what}: ${ms} ms`] : [];
    });
    expect(slow).toEqual([]);
  });
});
