import { ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { archivedThreads, excerptOf, searchHits } from "./harnessSearch";

const shell = (id: string, title: string, archivedAt: string | null, code: string | null) => ({
  id: ThreadId.make(id),
  title,
  archivedAt,
  issues: code === null ? [] : [{ displayKey: code, title: `${code} task` }],
});

const SHELLS = [
  shell("live", "KAS-042 coordinator", null, "KAS-042"),
  shell("old", "Widget embed", "2026-12-12T10:00:00.000Z", "BRC-2497"),
  shell("loose", "Scratch notes", "2026-12-10T10:00:00.000Z", null),
];

describe("Resolver search and archive", () => {
  it("lists archived sessions with their task", () => {
    expect(archivedThreads(SHELLS)).toEqual([
      {
        threadId: "old",
        title: "Widget embed",
        ticketCode: "BRC-2497",
        ticketTitle: "BRC-2497 task",
        archivedAt: "2026-12-12T10:00:00.000Z",
      },
      {
        threadId: "loose",
        title: "Scratch notes",
        ticketCode: null,
        ticketTitle: null,
        archivedAt: "2026-12-10T10:00:00.000Z",
      },
    ]);
  });

  it("puts message matches first, then sessions whose task Invoyer matched", () => {
    const hits = searchHits({
      query: "lessons",
      matches: [
        {
          threadId: ThreadId.make("live"),
          projectId: ProjectId.make("p"),
          source: "assistant",
          snippet: "syncs Lessons on save",
          messageCreatedAt: null,
          hits: 3,
        },
      ],
      shells: SHELLS,
      ticketCodes: ["BRC-2497"],
    });
    expect(hits).toEqual([
      {
        threadId: "live",
        title: "KAS-042 coordinator",
        ticketCode: "KAS-042",
        archived: false,
        matches: 3,
        excerpt: { before: "syncs ", match: "Lessons", after: " on save" },
      },
      {
        threadId: "old",
        title: "Widget embed",
        ticketCode: "BRC-2497",
        archived: true,
        matches: 1,
        excerpt: null,
      },
    ]);
    expect(excerptOf("no hit here", "zz")).toEqual({ before: "no hit here", match: "", after: "" });
  });
});
