import type { HarnessSignoff } from "@t3tools/contracts/harnessSessions";
import { withoutTokens } from "@t3tools/shared/ownerText";

// Tokens the smoke and push gates ask the owner to click (CLAUDE.md, Gate 3 / protected push).
const SIGNOFF =
  /\b(prod-smoke-pass|smoke-pass)\s+[0-9a-z]{6,64}\b|\b(push-confirm)\s+\S+\/\S+\s+[0-9a-f]{7,40}\b/iu;

const TEST_OK = /(?<![\w-])test-ok\s+(?<tree>[0-9a-f]{12,64})(?![\w-])/gu;
const GO_LIVE = /(?<![\w-])go-live\s+[^\s/]+\/(?<branch>\S+)\s+(?<sha>[0-9a-f]{12,64})(?![\w-])/gu;

/** What a question about a test asks the owner to accept: the content by its tree or its commit. */
export type TestToken =
  | { readonly kind: "test-ok"; readonly tree: string }
  | { readonly kind: "go-live"; readonly branch: string; readonly sha: string };

/** The one token about a test in a question; two of them would leave open what is accepted. */
export function testTokenIn(text: string): TestToken | null {
  const tokens = [
    ...Array.from(text.matchAll(TEST_OK), ({ groups }): TestToken => ({
      kind: "test-ok",
      tree: groups!["tree"]!,
    })),
    ...Array.from(text.matchAll(GO_LIVE), ({ groups }): TestToken => ({
      kind: "go-live",
      branch: groups!["branch"]!,
      sha: groups!["sha"]!,
    })),
  ];
  return tokens.length === 1 ? tokens[0]! : null;
}

/** What was asked before a test had one question. The owner's script still counts an answer to it. */
const OLD_KIND =
  /smoke-pass\s+[0-9a-f]{4}|smoke-step\s+[0-9a-f]{8}\s+\d+\/\d|push-confirm\s+\S+\s+[0-9a-f]{4}/iu;

const NO_LONGER_ASKED =
  "This kind of question is no longer used. Test it anew and ask with test_record.py question.";
export const ASK_ITS_QUESTION =
  "It holds a sign-off that the owner would not see. Only the question that `test_record.py question` prints may hold one, once and in the question itself.";

/**
 * What an agent is told whose text holds something to sign off, which the apps leave out; null when
 * it holds none.
 */
export const whyNoSignOff = (text: string): string | null =>
  OLD_KIND.test(text) ? NO_LONGER_ASKED : withoutTokens(text) === text ? null : ASK_ITS_QUESTION;

/** A question without the one token about a test that it may hold, as `testTokenIn` reads it. */
export const besideItsToken = (question: string): string =>
  testTokenIn(question) === null ? question : question.replace(TEST_OK, "").replace(GO_LIVE, "");

/** The sign-off a question or approval asks for, if any. */
export function signoffIn(text: string): HarnessSignoff | null {
  const match = SIGNOFF.exec(text);
  return match === null
    ? (testTokenIn(text)?.kind ?? null)
    : ((match[1] ?? match[2])!.toLowerCase() as HarnessSignoff);
}
