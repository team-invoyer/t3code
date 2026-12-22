import type { HarnessSignoff } from "@t3tools/contracts/harnessSessions";

// Tokens the smoke and push gates ask the owner to click (CLAUDE.md, Gate 3 / protected push).
const SIGNOFF =
  /\b(prod-smoke-pass|smoke-pass)\s+[0-9a-z]{6,64}\b|\b(push-confirm)\s+\S+\/\S+\s+[0-9a-f]{7,40}\b/iu;

/** The sign-off a question or approval asks for, if any. */
export function signoffIn(text: string): HarnessSignoff | null {
  const match = SIGNOFF.exec(text);
  return match === null ? null : ((match[1] ?? match[2])!.toLowerCase() as HarnessSignoff);
}
