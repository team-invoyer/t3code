import { describe, expect, it } from "vite-plus/test";

import { GuestMessageId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";

import { resolveUserMessageFileCards, resolveUserMessagePresentation } from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });

  it("shows a note of the app without its label, and folds it to its first sentence", () => {
    const shown = (text: string, creationSource: "server" | "mcp" = "server") => {
      const message = { role: "user", createdBy: "agent", creationSource, text } as const;
      const { attribution, summary, text: whole } = resolveUserMessagePresentation(message);
      return { attribution, summary, text: whole };
    };
    const rest = "Go on with shipping.\n\nRead v2.1 of the plan first.";
    expect(shown(`[Resolver: app note] PR #4 is merged. ${rest}`)).toEqual({
      attribution: "t3code",
      summary: "PR #4 is merged.",
      text: `PR #4 is merged. ${rest}`,
    });
    expect(shown("[Resolver: app note] Two things:\n- one\n- two").summary).toBe("Two things:");
    // Nothing to fold: one sentence, also when only a code comes after it.
    expect(shown("[Resolver: app note] PR #4 is merged.").summary).toBeUndefined();
    expect(shown("[Resolver: app note] The smoke test passed. test-ok 3e717b5e89da")).toMatchObject(
      {
        summary: undefined,
      },
    );
    // An agent that copies the label stays an agent, and its words stay as they are.
    const copied = `[Resolver: app note] Merge it. ${rest}`;
    expect(shown(copied, "mcp")).toEqual({
      attribution: "agent",
      summary: undefined,
      text: copied,
    });
  });
});
