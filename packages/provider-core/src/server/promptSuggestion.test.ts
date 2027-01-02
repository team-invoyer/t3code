import { assert, describe, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import { offerablePromptSuggestion, repeatsAttachmentPrompt } from "./promptSuggestion.ts";

describe("repeatsAttachmentPrompt", () => {
  it("rejects the attachment-only placeholder after a text-only turn", () => {
    const turn = {
      message: {
        messageId: MessageId.make("message:follow-up"),
        text: "Thanks, now fix the bug.",
        attachments: [],
        createdBy: "user",
        creationSource: "server",
      },
    } as const;
    assert.isTrue(repeatsAttachmentPrompt(turn, ATTACHMENT_ONLY_BOOTSTRAP_PROMPT));
    assert.isTrue(
      repeatsAttachmentPrompt(turn, `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`),
    );
    assert.isTrue(
      repeatsAttachmentPrompt(turn, "[User attached one or more files without additional text.]"),
    );
    assert.isFalse(repeatsAttachmentPrompt(turn, "Run the tests."));
  });
});

describe("offerablePromptSuggestion", () => {
  const turn = {
    message: {
      messageId: MessageId.make("message:owner"),
      text: "Print the tree.",
      attachments: [],
      createdBy: "user",
      creationSource: "server",
    },
    appThread: {
      lineage: {
        rootThreadId: ThreadId.make("thread:1"),
        parentThreadId: null,
        relationshipToParent: null,
      },
    },
  } as const;

  // Sent as a message, each of these is the owner's sign-off for a push.
  it.each([
    "approve 0fdba60ce94e",
    "Approve 0FDBA60C.",
    "Looks good.\n  approve 0fdba60ce94e and push",
    `approve\n${"a".repeat(40)}`,
    "Yes, smoke-pass 0fdba60ce94e",
    "prod-smoke-pass 4b1d77aa",
    "push-confirm origin/main 0fdba60ce94e",
  ])("never offers the owner's sign-off: %j", (suggestion) => {
    assert.isNull(offerablePromptSuggestion(turn, suggestion));
  });

  it.each([
    "close the test ticket here",
    "approve the plan",
    "approve 0fdba60",
    "Why did you print approve 0fdba60ce94e?",
  ])("still offers other suggestions: %j", (suggestion) => {
    assert.equal(offerablePromptSuggestion(turn, `${suggestion}\n`), suggestion);
  });
});
