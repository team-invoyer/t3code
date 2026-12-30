import { assert, it } from "@effect/vitest";

import {
  contextFill,
  ownersStep,
  resumePrompt,
  smokeRunBlocks,
  smokeStep,
  transcriptPath,
} from "./rollover.ts";

const usage = (
  input: number,
  created: number,
  read: number,
  output: number,
  context: number | null,
) => ({
  inputTokens: input,
  cacheCreationInputTokens: created,
  cacheReadInputTokens: read,
  outputTokens: output,
  contextTokens: context,
});

it("fill is the last request over the window", () => {
  assert.closeTo(contextFill(usage(8, 95_670, 285_637, 425, 95_692), 200_000)!, 0.47846, 1e-4);
});

it("fill falls back to the turn's total and never exceeds one", () => {
  assert.strictEqual(contextFill(usage(100, 0, 0, 0, null), 1_000), 0.1);
  assert.strictEqual(contextFill(usage(5_000, 0, 0, 0, null), 1_000), 1);
  assert.isNull(contextFill(usage(100, 0, 0, 0, null), null));
  assert.isNull(contextFill(usage(100, 0, 0, 0, null), 0));
  assert.isNull(contextFill(usage(0, 0, 0, 0, null), 1_000), "a stopped turn has no reading");
});

it("the transcript path follows the CLI folder naming", () => {
  assert.strictEqual(
    transcriptPath("/Users/o", "/Users/o/Code/my.app", "abc"),
    "/Users/o/.claude/projects/-Users-o-Code-my-app/abc.jsonl",
  );
});

it("the resume prompt carries the handoff, the ticket and the old session", () => {
  const text = resumePrompt({
    oldSession: "4",
    claudeSessionId: "uuid-1",
    transcript: "/t.jsonl",
    ticket: "DEF-042",
    handoff: "Next: write the migration.",
  });
  for (const part of [
    "session 4",
    "Ticket: DEF-042",
    "Old session id: uuid-1",
    "/t.jsonl",
    "Next: write the migration.",
  ]) {
    assert.include(text, part);
  }
  assert.notInclude(
    resumePrompt({
      oldSession: "4",
      claudeSessionId: "u",
      transcript: null,
      ticket: null,
      handoff: "h",
    }),
    "Ticket:",
  );
});

it("a smoke question names its run and position", () => {
  assert.deepStrictEqual(smokeStep("smoke-step abcd1234 2/7 \u2014 click the save button"), {
    run: "abcd1234",
    n: 2,
    total: 7,
  });
  assert.isNull(smokeStep("Which database? smoke-step is mentioned here"));
  assert.isNull(smokeStep("smoke-step abcd 2/7"), "a run id is 8 hex characters");
  assert.isNull(smokeStep("no step here"));
});

it("the owner's answer about a test stays in the transcript that asked", () => {
  const asked = ownersStep("ABC-160 is tested. test-ok 0123456789ab");
  assert.isNotNull(asked);
  assert.isTrue(smokeRunBlocks({ step: asked, open: true, thisTurn: false }));
  assert.isTrue(smokeRunBlocks({ step: asked, open: false, thisTurn: true }));
  assert.isFalse(smokeRunBlocks({ step: asked, open: false, thisTurn: false }));
  assert.isNotNull(ownersStep("go-live origin/main 0123456789ab"));
  assert.strictEqual(ownersStep("smoke-step abcd1234 2/7")?.total, 7);
  assert.isNull(ownersStep("When do we go-live?"));
});

it("a run blocks a rollover until its last step is done", () => {
  const middle = { run: "abcd1234", n: 2, total: 7 };
  const last = { run: "abcd1234", n: 7, total: 7 };
  assert.isTrue(smokeRunBlocks({ step: middle, open: false, thisTurn: false }));
  assert.isTrue(smokeRunBlocks({ step: last, open: true, thisTurn: false }));
  assert.isTrue(smokeRunBlocks({ step: last, open: false, thisTurn: true }));
  assert.isFalse(smokeRunBlocks({ step: last, open: false, thisTurn: false }));
  assert.isFalse(smokeRunBlocks(null));
});
