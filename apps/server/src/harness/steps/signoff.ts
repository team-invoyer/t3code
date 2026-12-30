import type { HarnessSignoff } from "@t3tools/contracts/harnessSessions";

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

/** The sign-off a question or approval asks for, if any. */
export function signoffIn(text: string): HarnessSignoff | null {
  const match = SIGNOFF.exec(text);
  return match === null
    ? (testTokenIn(text)?.kind ?? null)
    : ((match[1] ?? match[2])!.toLowerCase() as HarnessSignoff);
}
